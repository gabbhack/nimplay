import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReply, type WorkerResult } from '../../web/src/infrastructure/worker-replies.ts';
import { protocol } from '../../web/src/workers/protocol.ts';
import { artifactBase, progress, publicResult, runOptions, versionOf } from '../../web/src/sdk/contract.ts';
import type { API } from '../../web/src/sdk/types.ts';
import * as sdk from '../../web/src/sdk/v1.ts';

const api: API = sdk;
const invalid = { name: 'NimPlayError', code: 'INVALID_ARGUMENT' };

void test('SDK accepts only an explicit, stable Nim version', () => {
  for (const version of ['0.0.0', '1.6.10', '2.4.4', '12.3.40'])
    assert.equal(versionOf({ version }), version);
  for (const version of [
    undefined,
    null,
    2,
    '',
    '2.4',
    ' 2.4.4',
    '2.04.4',
    '00.1.1',
    '2.4.4-rc1',
    'devel',
    'latest',
  ])
    assert.throws(() => versionOf({ version }), invalid);
  for (const value of [null, [], {}, { version: '2.4.4', extra: undefined }])
    assert.throws(() => versionOf(value), invalid);
});

void test('SDK rejects invalid input before abort and environment checks and preserves terminal disposal', async () => {
  assert.deepEqual(Object.keys(sdk).sort(), ['NimPlayError', 'createNim']);
  const client = api.createNim({ version: '2.4.4' });
  const signal = AbortSignal.abort('custom');
  await assert.rejects(client.run('', { signal, stdin: 'a'.repeat(16385) }), invalid);
  await assert.rejects(
    client.run('', { signal }),
    (err) => err instanceof DOMException && err.name === 'AbortError',
  );
  await assert.rejects(
    client.run(''),
    (err) => err instanceof api.NimPlayError && err.code === 'UNAVAILABLE',
  );
  client.stop();
  client.dispose();
  client.dispose();
  await assert.rejects(client.run('', { signal, stdin: 'a'.repeat(16385) }), { code: 'DISPOSED' });
});

void test('SDK limits source by UTF-8 bytes and stdin by UTF-16 code units', () => {
  const limit = 1024 * 1024;
  const source = 'é'.repeat(limit / 2);
  const stdin = '😀'.repeat(8192);
  const controller = new AbortController();
  const options = { stdin, signal: controller.signal, onProgress: () => {} };
  const snapshot = runOptions(source, options);
  options.stdin = '';
  assert.equal(snapshot.stdin, stdin);
  assert.equal(snapshot.signal, controller.signal);
  assert.equal(snapshot.onProgress, options.onProgress);
  assert.equal(runOptions('', { stdin: undefined, signal: undefined, onProgress: undefined }).stdin, '');
  assert.equal(runOptions('a'.repeat(limit)).stdin, '');
  for (const bad of [null, {}, ' ' + source, 'a'.repeat(limit + 1)])
    assert.throws(() => runOptions(bad), invalid);
  for (const bad of [
    null,
    [],
    0,
    { format: 'run' },
    { linux: undefined },
    { stdin: null },
    { stdin: stdin + ' ' },
    { signal: {} },
    { onProgress: 3 },
  ])
    assert.throws(() => runOptions('', bad), invalid);
});

void test('SDK resolves components relative to the script and rejects malformed explicit bases', () => {
  const script = 'https://cdn.example/blog/sdk/1.0.0/nimplay.min.js';
  assert.equal(artifactBase(script, null).href, 'https://cdn.example/blog/artifacts/sha256/');
  const custom = 'https://static.example/files/';
  assert.equal(artifactBase(script, custom).href, custom);
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const local = 'http://' + host + ':1234/';
    assert.equal(artifactBase(local + 'sdk/1.0.0/nimplay.min.js', null).href, local + 'artifacts/sha256/');
    assert.equal(artifactBase(script, local).href, local);
  }
  for (const invalid of [
    '',
    ' ',
    './files/',
    'https://cdn.example/files',
    'https://cdn.example',
    'https:cdn.example/',
    'https://user@cdn.example/files/',
    custom + '?q=a',
    custom + '#x',
    custom + '?',
    custom + '#',
    'http://cdn.example/',
    'data:text/plain,x',
    'file:///tmp/',
  ])
    assert.throws(() => artifactBase(script, invalid), { code: 'UNAVAILABLE' });
  for (const src of ['', 'blob:https://example/a', 'http://cdn.example/test.js', 'data:,'])
    assert.throws(() => artifactBase(src, custom), { code: 'UNAVAILABLE' });
});

void test('SDK omits internal result fields and preserves unknown diagnostic locations and failed static exit zero', () => {
  const unknown = { file: '???', line: 0, column: 0, level: 'Error', message: 'no location' };
  const main = { ...unknown, file: '/tmp/main.nim', line: 1, column: 14 };
  const lib = { ...main, file: '/nim/lib/std/math.nim' };
  const extra = { ...unknown, internal: 'hidden' };
  const result = {
    version: protocol,
    type: 'result',
    format: 'run',
    code: 0,
    output: ' 42\n',
    stderr: 'stderr\n',
    diagnostics: [extra, main, lib],
    wasm: new Blob(),
    imports: [],
    exports: [],
    trap: undefined,
  } satisfies WorkerResult;
  assert.ok(isReply(result));
  const output = publicResult('2.4.4', result);
  assert.deepEqual(output, {
    version: '2.4.4',
    compiled: false,
    exitCode: 0,
    stdout: ' 42\n',
    stderr: 'stderr\n',
    diagnostics: [unknown, { ...main, file: 'main.nim' }, lib],
    truncated: false,
    escaped: false,
  });
  const fields = { compiled: true, trap: 'trap', compileMs: 0, runMs: 1.5, escaped: true, truncated: true };
  assert.deepEqual(publicResult('2.4.4', { ...result, ...fields }), { ...output, ...fields });
});

void test('SDK progress exposes byte counters only during downloads', () => {
  const job = { stage: '', bytes: 5, transferSize: 10 };
  assert.equal(progress(job), undefined);
  for (const stage of ['Queued', 'Loading', 'Starting', 'Checking', 'Compiling', 'Running'])
    assert.deepEqual(progress({ ...job, stage }), { stage: stage.toLowerCase() });
  assert.deepEqual(progress({ ...job, stage: 'Downloading' }), {
    stage: 'downloading',
    loadedBytes: 5,
    totalBytes: 10,
  });
});
