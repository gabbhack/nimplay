import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReply } from '../../web/src/infrastructure/worker-replies.ts';
import { parseFlags } from '../../web/src/domain/flags.ts';
import { isJob, type Job } from '../../web/src/workers/requests.ts';
import { protocol } from '../../web/src/workers/protocol.ts';

void test('worker replies require a known version, event type and payload', () => {
  const valid = {
    version: protocol,
    type: 'result',
    format: 'js',
    code: 0,
    output: '',
    stderr: '',
    diagnostics: [],
  };
  assert.ok(isReply(valid));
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
