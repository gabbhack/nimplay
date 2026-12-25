import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureProject,
  toPortableState,
  toRunInput,
  validateInputs,
  type ProjectState,
} from '../../web/src/domain/project.ts';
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
  const captured = captureProject(state, installed);
  installed[0] = { ...kit, sha: 'b'.repeat(40) };
  assert.deepEqual(toPortableState(captured), state);
  assert.deepEqual(toRunInput(captured).packages, [{ name: 'kit', sha, files }]);
  assert.equal(toRunInput(captured).packages[0]?.files[0]?.data, data);
  assert.deepEqual(toRunInput(captureProject(state, installed)).packages, []);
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
    const url = new URL(await shareURL({ ...state, source }, base));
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
