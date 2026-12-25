import { readLibrary } from '../../web/src/domain/compiler.ts';
import { validateLocks } from '../../web/src/domain/selection.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toRunInput, validateInputs, type ProjectState } from '../../web/src/domain/project.ts';
import { normalizeFlags, parseFlags } from '../../web/src/domain/flags.ts';
import { split, matches, comparable } from '../../web/src/domain/diff.ts';
import { validateState, readSettings, readLink, shareURL } from '../../web/src/infrastructure/share.ts';
import { readCatalog } from '../../web/src/infrastructure/catalog.ts';
import { gzipSync } from 'node:zlib';

const sha = 'a'.repeat(40);
const state: ProjectState = {
  source: 'echo "🌎"',
  modules: [['lib/one.nim', 'const one = 1']],
  flags: '-d:release',
  packages: ['kit@v1'],
  locks: { kit: sha },
  selected: [{ id: '2.2.16', format: 'nif' }],
  inputs: [{ input: '42' }],
};
const base = 'https://test.invalid/?embed=1';
const legacy = (values: unknown) => Buffer.from(JSON.stringify(values)).toString('base64url');

void test('portable state excludes blobs and queued jobs keep their selected revision', () => {
  const data = new Blob(['a']);
  const files = [{ path: 'a.bin', data }];
  const kit = { name: 'kit', sha, files };
  const installed = [kit];
  const captured = toRunInput(state, installed);
  installed[0] = { ...kit, sha: 'b'.repeat(40) };
  assert.equal('mounted' in state || 'files' in state, false);
  assert.deepEqual(state.packages, ['kit@v1']);
  assert.deepEqual(captured.packages, [{ name: 'kit', sha, files }]);
  assert.equal(captured.packages[0]?.files[0]?.data, data);
  assert.deepEqual(toRunInput(state, installed).packages, []);
});

void test('legacy Directory links, JSON projects and gzip fragments round trip without a browser', async () => {
  const short = '#b=ZWNobyA0Mg&v=2.2.16&f=nif&p=kit@v1&r=' + legacy(state.locks);
  const old = await readLink(short, '');
  assert.equal(old.files.get('main.nim'), 'echo 42');
  assert.equal(old.selected[0]?.format, 'nif');
  assert.deepEqual(old.locks, state.locks);
  const saved = validateState(JSON.parse(JSON.stringify(state)));
  const compressed = '#z=' + gzipSync(JSON.stringify(state)).toString('base64url');
  assert.deepEqual((await readLink(compressed, '')).files, saved.files);
  for (const source of [state.source, state.source.repeat(300)]) {
    const url = new URL(await shareURL({ ...state, source }, base, { legacy: true }));
    assert.equal(url.search, '');
    assert.equal(url.hash.startsWith('#z='), source.length > 1024);
    assert.deepEqual(await readLink(url.hash, ''), validateState({ ...state, source }));
  }
});

void test('share fields cannot conflict or supply options for an absent pane', async () => {
  const link = '#b=ZWNobyA0Mg&v=2.4.4';
  assert.equal((await readLink(link, '')).selected[0]?.format, 'run');
  const pair = await readLink(link + ',2.2.16&f=js,c&o=' + legacy([{ flags: '-d:one' }]), '');
  assert.deepEqual(
    pair.selected.map((p) => [p.format, p.flags]),
    [
      ['js', '-d:one'],
      ['c', ''],
    ],
  );
  const zipped = gzipSync(JSON.stringify(state)).toString('base64url');
  for (const hash of [
    link + '&f=&f=js',
    link + '&f=',
    link + '&f=c,',
    link + '&v=2.2.16',
    link + '&b=',
    '#z=' + zipped + '&z=',
    link + '&flags=&flags=-d:two',
    ...['files', 'o', 'i'].map((field) => link + '&' + field + '=' + legacy([]) + '&' + field + '='),
    '#b=&o=' + legacy([{}]),
    link + '&o=' + legacy([{}, {}]),
    ...[null, 1, 'js', [], { id: '2.2.16' }, { format: 'js' }].map((opt) => link + '&o=' + legacy([opt])),
  ]) {
    await assert.rejects(readLink(hash, ''), hash);
  }
});

void test('validate stdin, test cases and pins before use', () => {
  const plain = { input: 'a' },
    trial = { input: 'x', expected: '' };
  for (const cases of [[], [plain], [trial, trial]]) assert.deepEqual(validateInputs(cases), cases);
  for (const bad of [
    null,
    [null],
    [plain, trial],
    [{ input: 5 }],
    [{ input: 'x', expected: false }],
    [{ input: 'x'.repeat(16385) }],
    Array(17).fill(trial),
  ]) {
    assert.throws(() => validateInputs(bad), /Invalid input/);
  }
  for (const bad of [
    null,
    [],
    { '../bad': sha },
    { greeting: 'HEAD' },
    { greeting: [sha] },
    { greeting: 'cdn-' + sha },
    Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`lib${i}`, sha])),
  ])
    assert.throws(() => validateLocks(bad), /Invalid package revisions/);
});

void test('packed library sizes stay inside the payload', () => {
  const decode = (text: string) => readLibrary(new TextEncoder().encode(text), new TextDecoder());
  assert.deepEqual(decode('{"a":1,"b":2}\nabc'), [
    ['a', Uint8Array.of(97)],
    ['b', Uint8Array.of(98, 99)],
  ]);
  for (const bad of ['{}', '[]\n', '{"a":-1}\n', '{"a":1.5}\nxx', '{"a":1,"b":2}\nab'])
    assert.throws(() => decode(bad));
});

void test('invalid project, input, settings, pins and compiler metadata never reach the workspace', async () => {
  assert.throws(() => readSettings({ ...state, selected: [{ id: '../compiler' }] }));
  assert.throws(() => validateState({ ...state, modules: [['main.nim', 'overwrite']] }));
  assert.throws(() => validateState({ ...state, packages: ['kit@v2', 'kit@v1'] }));
  assert.throws(() => validateInputs([{ input: 'a' }, { input: 'b' }]));
  await assert.rejects(readLink('#b=ZWNobyA0Mg&f=js', ''));
  await assert.rejects(readLink('#b=&v=2.4.4&f=run,js', ''));
  await assert.rejects(readLink('#b=&r=' + legacy(state.locks), ''));
  const entry = {
    id: '2.4.4',
    version: '2.4.4',
    engine: 'Nim',
    formats: ['c'],
    files: { 'nim.js': { size: 12, sha256: 'a'.repeat(64) } },
  };
  assert.deepEqual(readCatalog([entry]), [entry]);
  assert.throws(() => readCatalog([entry, entry]));
  assert.throws(() => readCatalog([{ ...entry, files: { '../x': entry.files['nim.js'] } }]));
  assert.throws(() => readCatalog([{ ...entry, files: { 'nim.js': { size: -1, sha256: 'a'.repeat(64) } } }]));
});

void test('settings strip unrelated fields and bound project and pane options', async () => {
  const linux = { mode: 'threads', audio: false, display: true };
  const pane = { id: 'devel', revision: sha, linux, inherit: false, target: 'x'.repeat(128) };
  const settings = { selected: [pane], packages: ['kit'], flags: '' };
  assert.deepEqual(readSettings({ ...settings, source: 'ignored', modules: [] }), settings);
  for (const option of [
    { id: 'a'.repeat(129) },
    { format: '1' },
    { target: 'x'.repeat(129) },
    { revision: sha.slice(1) },
    { inherit: 0 },
    { linux: { ...linux, mode: 'other' } },
    { linux: { ...linux, display: 1 } },
  ])
    assert.throws(() => readSettings({ ...settings, selected: [{ ...pane, ...option }] }));
  assert.throws(() => readSettings({ ...settings, packages: Array(129).fill('kit') }));
  assert.throws(() => readSettings({ ...settings, selected: Array(7).fill(pane) }));
  assert.throws(() => validateState({ ...state, modules: [['lib.nim', '', 'extra']] }));
  await assert.rejects(readLink('#' + 'x'.repeat(1900000), ''));
});

void test('catalog checks every shared file, digest, layer and compiler capability', () => {
  const file = { size: 512 * 1024 * 1024, sha256: 'a'.repeat(64), folder: 'wasi', layer: 'core' };
  const compiler = {
    id: 'devel',
    version: '2.5.0',
    engine: 'Nim',
    formats: ['js'],
    files: { 'nim.js': file },
  };
  assert.deepEqual(readCatalog([{ ...compiler, ignored: true }]), [compiler]);
  for (const change of [
    { size: file.size + 1 },
    { size: 0 },
    { size: 0.1 },
    { sha256: 'z'.repeat(64) },
    { folder: '../other' },
    { layer: 'other' },
  ])
    assert.throws(() => readCatalog([{ ...compiler, linux: { 'guest.js': { ...file, ...change } } }]));
  for (const change of [
    { engine: 'Nimble' },
    { bridgeVersion: 0 },
    { packageC: 1 },
    { revision: 'dev' },
    { formats: ['../run'] },
    { files: {} },
    { linux: null },
  ])
    assert.throws(() => readCatalog([{ ...compiler, ...change }]));
  assert.throws(() => readCatalog([]));
  assert.throws(() => readCatalog([{ ...compiler, files: { ['__proto__']: file } }]));
  const files = { ...compiler.files, ['__proto__']: file };
  assert.deepEqual(Object.keys(readCatalog([{ ...compiler, files }])[0]?.files ?? {}), ['nim.js']);
});

void test('flag order and diff whitespace options remain explicit', () => {
  assert.equal(normalizeFlags(' -d:danger  --checks:on  '), '-d:danger --checks:on');
  assert.deepEqual(parseFlags('-d:danger --checks:on --boundChecks:off'), {
    defines: ['danger'],
    opt: 'speed',
    checks: true,
    bounds: false,
  });
  assert.throws(() => parseFlags('--out:other'));
  assert.deepEqual(split('abc\n\n', 'run', false), ['abc\n', '\n']);
  assert.deepEqual(matches(['a b'], ['ab'], true), [
    [0, 0],
    [1, 1],
  ]);
  assert.deepEqual(matches(['a b'], ['ab'], false), [[1, 1]]);
  assert.equal(
    comparable({ code: 0, format: 'run', revision: 1 }, { code: 0, format: 'run', revision: 2 }),
    false,
  );
});
