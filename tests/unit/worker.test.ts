import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReply, type WorkerResult } from '../../web/src/infrastructure/worker-replies.ts';
import { parseFlags } from '../../web/src/domain/flags.ts';
import { isJob, isSdkJob, readNimonyRequest, type Job } from '../../web/src/workers/requests.ts';
import { protocol } from '../../web/src/workers/protocol.ts';

void test('Nimony can request only mounted sources with IDs assigned by the worker', () => {
  const path = '/packages/kit/kit.nim';
  const ids = new Map([[path, 'web_1']]);
  for (const include of [true, false]) {
    const next = readNimonyRequest({ path, include, id: '--isMain' }, ids);
    assert.deepEqual(next, { path, id: 'web_1', include, location: undefined });
  }
  const location = 'lib/part.nim(3, 1)';
  assert.equal(readNimonyRequest({ path, include: false, location }, ids).location, location);
  for (const invalid of [
    null,
    [],
    { path },
    { path, include: 1 },
    { path, include: false, location: [] },
    { path: '/src/missing.nim', include: true },
    { path: '../kit.nim', include: false },
  ])
    assert.throws(() => readNimonyRequest(invalid, ids), /Invalid Nimony/);
});

void test('worker replies require a known version, event type and payload', () => {
  const valid = {
    version: protocol,
    type: 'result',
    format: 'js',
    code: 0,
    output: '',
    stderr: '',
    diagnostics: [],
  } satisfies WorkerResult;
  assert.ok(isReply(valid));
  const testCase = { input: '', expected: '', actual: '', code: 0, escaped: true };
  const symbol = { name: 'write', kind: 'function' };
  const full = {
    ...valid,
    cases: [testCase],
    compiled: true,
    truncated: false,
    escaped: false,
    trap: '',
    linux: false,
    bridgeWarning: '',
    inputIgnored: true,
    compileMs: 1.5,
    runMs: 2,
    wasm: new Blob(),
    nif: new Blob(),
    imports: [{ ...symbol, module: 'wasi' }],
    exports: [symbol],
  } satisfies Required<WorkerResult>;
  assert.ok(isReply(full));
  for (const [field, value] of Object.entries(full)) {
    const invalid = typeof value === 'string' ? false : typeof value === 'boolean' ? 1 : 'wrong type';
    assert.ok(!isReply({ ...full, [field]: invalid }), field);
  }
  for (const invalid of [
    { code: Number.MAX_SAFE_INTEGER + 1 },
    { diagnostics: Array<unknown>(1) },
    { wasm: { size: 0 } },
    { nif: new Uint8Array() },
    { imports: [symbol] },
    { exports: [{ ...symbol, name: null }] },
    { cases: [{ ...testCase, code: 0.5 }] },
    { cases: [{ ...testCase, escaped: 'yes' }] },
  ])
    assert.ok(!isReply({ ...valid, ...invalid }));
  assert.ok(!isReply({ ...valid, version: 0 }));
  assert.ok(!isReply({ ...valid, diagnostics: [{}] }));
  assert.ok(!isReply({ version: protocol, type: 'stage', stage: 'Done' }));
  assert.ok(
    !isReply({
      version: protocol,
      type: 'frame',
      frame: { width: 800, height: 450, data: new Uint8Array(1) },
    }),
  );
  assert.ok(isReply({ version: protocol, type: 'formatted', output: 'discard' }));
  assert.ok(!isReply({ output: 'discard' }));
});

void test('display and PCM events require matching dimensions and binary views', () => {
  const frame = { width: 800, height: 450, data: new Uint8ClampedArray(800 * 450 * 4) };
  assert.ok(isReply({ version: protocol, type: 'frame', frame }));
  assert.ok(!isReply({ version: protocol, type: 'frame', frame: { ...frame, width: 801 } }));
  const format = { rate: 48000, channels: 2, frameBytes: 4 };
  const pcm = { format, frames: 2, data: new Uint8Array(8) };
  assert.ok(isReply({ version: protocol, type: 'pcm', pcm }));
  for (const change of [{ frames: 1 }, { data: pcm.data.buffer }, { format: { ...format, channels: 3 } }])
    assert.ok(!isReply({ version: protocol, type: 'pcm', pcm: { ...pcm, ...change } }));
});

void test('worker checks incoming job structure and binary handles before starting a tool', () => {
  const valid: Job = {
    engine: 'Nim',
    source: 'echo 42',
    format: 'run',
    options: parseFlags(''),
    files: { 'nim.data': new ArrayBuffer(4) },
    project: {
      linux: { mode: 'single' },
      packages: [{ name: 'kit', files: [{ path: 'kit.nim', data: new Blob() }] }],
    },
  };
  assert.ok(isJob(valid));
  assert.ok(isJob({ ...valid, packageC: false }));
  assert.ok(isJob({ ...valid, bridgeVersion: 1, packageC: true }));
  assert.ok(!isJob({ ...valid, bridgeVersion: 0 }));
  assert.ok(!isJob({ ...valid, bridgeVersion: 1.5 }));
  assert.ok(!isJob({ ...valid, packageC: 'false' }));
  assert.ok(!isJob({ ...valid, format: '' }));
  assert.ok(!isJob({ ...valid, files: { 'nim.data': { byteLength: 4 } } }));
  assert.ok(
    !isJob({
      ...valid,
      project: { packages: [{ name: 'kit', files: [{ path: 'kit.nim', data: { size: 4 } }] }] },
    }),
  );
  assert.ok(!isJob({ ...valid, project: { cases: [{ input: 42 }] } }));
  assert.ok(!isJob({ ...valid, project: { linux: { mode: 'other' } } }));
});

void test('the headless worker accepts only fixed Nim WASI jobs with a single input', () => {
  const valid: Job = {
    engine: 'Nim',
    source: 'echo 42',
    format: 'run',
    options: parseFlags(''),
    files: {},
    project: { cases: [{ input: '' }] },
  };
  assert.ok(isSdkJob(valid));
  for (const change of [
    { engine: 'Nimony' as const },
    { format: 'wat' },
    { options: parseFlags('-d:release') },
    { project: { linux: { mode: 'single' as const } } },
    { project: { packages: [] } },
    { project: { modules: [] } },
    { project: { cases: [{ input: '', expected: '42' }] } },
  ])
    assert.ok(!isSdkJob({ ...valid, ...change }));
});

void test('the SDK requires both JavaScript buffers before making a worker Blob', async () => {
  const { sdkWorkerBlob } = await import('../../web/src/infrastructure/worker-client.ts');
  const nim = new TextEncoder().encode('nim').buffer;
  const wasi = new TextEncoder().encode('wasi').buffer;
  assert.throws(() => sdkWorkerBlob({ 'nim.js': nim }, 'worker'), /component/);
  assert.throws(() => sdkWorkerBlob({ 'wasi.js': wasi }, 'worker'), /component/);
  const blob = sdkWorkerBlob({ 'nim.js': nim, 'wasi.js': wasi }, 'worker');
  assert.equal(await blob.text(), 'nim\n;\nwasi\n;\nworker');
});
