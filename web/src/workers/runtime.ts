import { prepare } from '../../../src/wasi.js';
import { readVerified } from '../infrastructure/artifacts.ts';
import { validateWasm } from '../domain/wasm-profile.ts';
import { maxWasmBytes } from '../domain/prepared.ts';
import { maxLength } from '../domain/project.ts';
import type { WorkerReply } from '../infrastructure/worker-replies.ts';
import { record } from './requests.ts';
import { protocol, type RuntimeRequest } from './protocol.ts';
import { bytesWritten, limitMessage, maxBytes, stream } from './output.ts';

declare const self: DedicatedWorkerGlobalScope;

function request(data: unknown): data is RuntimeRequest {
  return (
    record(data) &&
    data.type === 'prepared' &&
    data.version === protocol &&
    data.program instanceof Blob &&
    data.program.type === 'application/wasm' &&
    data.program.size > 0 &&
    data.program.size <= maxWasmBytes &&
    typeof data.stdin === 'string' &&
    data.stdin.length <= maxLength &&
    Object.keys(data).length === 4
  );
}

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  self.onmessage = null;
  const stdout = stream(),
    stderr = stream();
  let start;
  try {
    if (!request(data)) throw Error('Invalid prepared program.');
    // The creator pins the digest in the read-only worker name, independently of the message.
    const bytes = await readVerified(data.program.stream(), 'prepared example', {
      size: data.program.size,
      sha256: self.name,
    });
    const module = await WebAssembly.compile(bytes);
    validateWasm(new Uint8Array(bytes));
    start = await prepare(module, stdout.write, stderr.write, new TextEncoder().encode(data.stdin));
  } catch {
    postMessage({
      type: 'error',
      version: protocol,
      error: 'Prepared program unavailable or incompatible.',
    } satisfies WorkerReply);
    return;
  }
  postMessage({ type: 'stage', version: protocol, stage: 'Running' } satisfies WorkerReply);
  const began = performance.now();
  let code = 1,
    trap;
  try {
    code = start();
  } catch (error) {
    trap = error instanceof Error ? error.message : String(error);
  }
  const truncated = bytesWritten > maxBytes;
  postMessage({
    version: protocol,
    type: 'result',
    format: 'prepared',
    compiled: true,
    code,
    diagnostics: [],
    ...(truncated
      ? { truncated, output: '', stderr: limitMessage + '\n' }
      : {
          ...stdout.preview(),
          stderr: stderr.text() + (trap ? trap + '\n' : ''),
          trap,
          runMs: performance.now() - began,
        }),
  } satisfies WorkerReply);
};
