import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';
import type { ProjectState } from '../../web/src/domain/project.ts';
import { readLink, shareURL, validateState } from '../../web/src/infrastructure/share.ts';
import encoded from '../../web/src/infrastructure/share-v1.json' with { type: 'json' };

const base = 'https://test.invalid/prefix/?embed=1&theme=light#old';
const pin = '0123456789abcdef'.repeat(2) + '01234567';
const project: ProjectState = {
  source: '\ufeffimport lib/help\r\necho "Привет 🌍"\n',
  modules: [
    ['lib/help.nim', 'echo 42\n'],
    ['empty.nim', ''],
  ],
  inputs: [
    { input: '🌍', expected: '' },
    { input: '', expected: '夏\r\n' },
  ],
  selected: [
    { id: '2.4.4', format: 'run' },
    { id: 'nimony-0.6.5', format: 'llvm', flags: '-d:test', inherit: false },
    {
      id: 'devel',
      format: 'macro',
      target: 'hello',
      revision: pin,
      linux: { mode: 'smp', display: false, audio: true },
    },
    { id: 'nimony-head', format: 'future', revision: pin },
    { id: '2.0.0', format: 'run', linux: { mode: 'single', display: true, audio: false } },
    { id: '01.2.3', format: 'check', linux: { mode: 'threads', display: true, audio: true } },
  ],
  flags: '-d:release',
  packages: ['kit@v1', 'pkg'],
  locks: { kit: pin, dep: 'cdn-' + 'e'.repeat(64), pkg: 'tag-v1:' + 'b'.repeat(64) },
};

void test('published v1 dictionary and links stay readable independently of the writer', async () => {
  const dictionary = Buffer.from(encoded, 'base64');
  assert.equal(
    createHash('sha256').update(dictionary).digest('hex'),
    'ae048a0cad7439cb983f3e6478293f496149407eb9736a5a9e6ccdb00f274def',
  );
  const state = await readLink('#c=1.p0ol6jJjTACGEwvqIZ_gnX1ckEl0YEpRAvYPQ4HH90OWM3IBAA', '');
  assert.equal(state.files.get('main.nim'), 'import std/strutils\necho "abc".toUpperAscii\n');
  assert.equal(state.selected[0]?.id, '2.4.4');
  assert.equal(state.selected[0].format, 'js');
});

void test('compact links preserve the whole project, exact revisions and a prefixed base', async () => {
  for (const inputs of [project.inputs, [{ input: '' }], [{ input: '', expected: '' }], []]) {
    const state = { ...project, inputs };
    const url = new URL(await shareURL(state, base));
    assert.equal(url.pathname, '/prefix/');
    assert.equal(url.search, '');
    assert.match(url.hash, /^#c=1\.[A-Za-z0-9_-]+$/);
    assert.deepEqual(await readLink(url.hash, 'fallback'), validateState(state));
  }
});

void test('tiny programs keep their shorter original fragment', async () => {
  const state = {
    source: 'echo 42',
    modules: [],
    inputs: [],
    selected: [{ id: '2.4.4', format: 'run' }],
    flags: '',
    packages: [],
    locks: {},
  };
  assert.equal(await shareURL(state, base), 'https://test.invalid/prefix/#b=ZWNobyA0Mg&v=2.4.4');
});

void test('the binary and gzip payloads each have their own 8 MiB allowance', async () => {
  const source = 'echo "hello!"\n'.repeat(500000);
  const state = { ...project, source, modules: [], inputs: [] };
  const compact = new URL(await shareURL(state, base));
  assert.match(compact.hash, /^#c=1\./);
  assert.ok((await readLink(compact.hash, '')).files.get('main.nim') === source);
  await assert.rejects(shareURL(state, base, { legacy: true }), /8 MiB/);

  const nearLimit = { ...state, source: 'a'.repeat(8 * 1024 * 1024 - 40) };
  const gzip = new URL(await shareURL(nearLimit, base));
  assert.match(gzip.hash, /^#z=/);
  assert.ok((await readLink(gzip.hash, '')).files.get('main.nim') === nearLimit.source);
  await assert.rejects(shareURL({ ...state, source: 'a'.repeat(8 * 1024 * 1024) }, base), /8 MiB/);
});

void test('unpaired UTF-16 surrogates survive sharing without replacement characters', async () => {
  for (const change of [
    { inputs: [{ input: 'a', expected: '\ud800' }] },
    { inputs: [{ input: '\udfff' }] },
    { modules: [['lib.nim', '\ud800!'] as [string, string]] },
    { selected: [{ id: '2.4.4', format: 'macro', target: '\ud800' }] },
    { source: '\udc00' },
  ]) {
    const state = { ...project, ...change };
    const { hash } = new URL(await shareURL(state, base));
    assert.deepEqual(await readLink(hash, ''), validateState(state));
  }
});

void test('reject malformed, conflicting and unsupported compact links', async () => {
  const valid = new URL(await shareURL(project, base)).hash;
  for (const hash of [
    '#c=',
    '#c=1.',
    '#c=9.abc',
    '#c=1.***',
    valid.slice(0, -5),
    valid + 'AAAA',
    valid.slice(0, 12) + (valid[12] === 'A' ? 'B' : 'A') + valid.slice(13),
    ...['c', 'b', 'z', 'files', 'i', 'p', 'r', 'v', 'f', 'o', 'flags'].map((k) => valid + '&' + k + '=x'),
  ]) {
    await assert.rejects(readLink(hash, 'local draft'), hash);
  }
});

void test('valid checksums cannot bypass binary bounds or project validation', async () => {
  function link(bytes: number[], size = [bytes.length]) {
    const data = Buffer.from(bytes);
    const frame = Buffer.concat([Buffer.from(size), deflateRawSync(data)]);
    const check = Buffer.alloc(4);
    check.writeUInt32LE(crc32(data, crc32(frame)));
    return '#c=1.' + Buffer.concat([check, frame]).toString('base64url');
  }
  for (const hash of [
    link([0, 65], [1]),
    link([0], [2]),
    link([0], [129, 128, 128, 4]), // 8 MiB + 1
    link([0, 255]), // invalid UTF-8
    link([7]), // too many panes
    link([1, 0, 3, 65]), // truncated compiler ID
    link([8, 64]), // too many modules
    link([8, 1, 8, ...Buffer.from('main.nim'), 0]), // duplicate main file
    link([16, 17]), // too many test cases
    link([64, 1, 1, 47]), // invalid package name
    link([128, 1, 1, 97, 0, ...Buffer.alloc(20, 1)]), // revision without a package selection
  ])
    await assert.rejects(readLink(hash, 'local draft'), hash);
});

void test('read original padded links, Directory pins and gzip projects', async () => {
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const hash =
    '#b=ZWNobyA0Mg==&v=2.4.4&f=js&p=kit@v1&r=' +
    b64({ kit: pin }) +
    '&o=' +
    b64([{ inherit: false }]) +
    '&files=' +
    b64(project.modules) +
    '&i=' +
    b64(project.inputs);
  const zipped = gzipSync(
    JSON.stringify({ source: 'echo 42', modules: project.modules, inputs: project.inputs }),
  ).toString('base64url');
  const legacy = await readLink(hash, '');
  assert.equal(legacy.files.get('main.nim'), 'echo 42');
  assert.equal(legacy.selected[0]?.inherit, false);
  assert.deepEqual(legacy.locks, { kit: pin });
  assert.deepEqual(legacy.inputs, project.inputs);
  assert.deepEqual(
    await readLink(
      '#z=' + zipped + '&v=2.4.4&f=js&p=kit@v1&r=' + b64({ kit: pin }) + '&o=' + b64([{ inherit: false }]),
      '',
    ),
    legacy,
  );
});

void test('Embed opens just the current source and exact compiler in the full editor', async () => {
  const { programURL, linkLimit } = await import('../../web/src/domain/fragment.ts');
  const root = 'https://play.invalid/tools/nim/';
  for (const source of ['', 'echo 42', project.source, '\t\n\n', '😀'.repeat(10000)]) {
    const url = new URL(programURL(root, source, '2.4.4'));
    assert.equal(url.origin + url.pathname, root);
    assert.equal(url.search, '');
    assert.match(url.hash, /^#b=[A-Za-z0-9_-]*&v=2\.4\.4$/);
    const state = await readLink(url.hash, 'fallback');
    assert.equal(state.files.get('main.nim'), source);
    assert.deepEqual(
      state.selected.map(({ id }) => id),
      ['2.4.4'],
    );
    assert.deepEqual(state.inputs, []);
  }
  assert.throws(() => programURL(root, 'a\ud800', '2.4.4'));
  assert.throws(() => programURL(root + 'x'.repeat(linkLimit), '', '2.4.4'));
});
