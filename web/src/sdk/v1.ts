import { CompilerFilesError, DownloadFailure } from '../application/run-job.ts';
import {
  DigestError,
  IntegrityError,
  sdkInstallations,
  type Installation,
} from '../infrastructure/installations.ts';
import {
  WorkerProtocolError,
  WorkerTimeoutError,
  WorkerUnavailableError,
} from '../infrastructure/worker-client.ts';
import { artifactBase, NimPlayError, progress, publicResult, runOptions, versionOf } from './contract.ts';
import type { Nim, Progress } from './types.ts';

export { NimPlayError };
declare const __NIMPLAY_CATALOG__: unknown;

// Read the native getter during script evaluation, bypassing named elements on the page.
const current: unknown =
  typeof document === 'undefined' ? null : Reflect.get(Document.prototype, 'currentScript', document);
const script =
  typeof HTMLScriptElement !== 'undefined' && current instanceof HTMLScriptElement ? current : null;
const src = script?.src ?? '';
const artifacts = script?.getAttribute('data-artifacts') ?? null;

let installations: Installation[] | undefined;
let clients = 0;
const running = new Set<() => void>();

function release() {
  if (!clients && !running.size) installations = undefined;
}

function update() {
  for (const notify of running) notify();
}

function compiler(version: string) {
  try {
    if (
      !globalThis.isSecureContext ||
      typeof crypto.subtle.digest !== 'function' ||
      typeof Worker !== 'function' ||
      typeof Blob !== 'function' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof DecompressionStream !== 'function' ||
      typeof fetch !== 'function'
    )
      throw Error();
    // A CSP may expose WebAssembly but refuse to compile even an empty module.
    new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  } catch {
    throw new NimPlayError(
      'UNAVAILABLE',
      'NimPlay requires a secure context, WebAssembly, workers, gzip and Web Crypto.',
    );
  }
  if (!installations) {
    const base = artifactBase(src, artifacts);
    try {
      installations = sdkInstallations(__NIMPLAY_CATALOG__, base, update);
    } catch {
      throw new NimPlayError('INTEGRITY', 'Invalid NimPlay compiler catalog.');
    }
  }
  const installation = installations.find((item) => item.version === version);
  if (!installation)
    throw new NimPlayError('VERSION_UNAVAILABLE', 'This release does not include that Nim version.');
  return installation;
}

function failure(error: Error | null) {
  const files = error instanceof CompilerFilesError || error instanceof DownloadFailure;
  const cause = files ? error.cause : error;
  if (cause instanceof IntegrityError)
    return new NimPlayError('INTEGRITY', 'Compiler integrity check failed.');
  if (cause instanceof DigestError) return new NimPlayError('UNAVAILABLE', 'Cannot verify compiler files.');
  if (files) return new NimPlayError('DOWNLOAD', 'Cannot load compiler files.');
  if (error instanceof WorkerUnavailableError)
    return new NimPlayError('UNAVAILABLE', 'Cannot start the compiler worker.');
  if (error instanceof WorkerTimeoutError)
    return new NimPlayError('TIMEOUT', 'The compiler worker timed out.');
  if (error instanceof WorkerProtocolError)
    return new NimPlayError('PROTOCOL', 'Unexpected compiler worker response.');
  return new NimPlayError('WORKER', 'The compiler worker failed.');
}

const aborted = () => new DOMException('The operation was aborted.', 'AbortError');

export function createNim(options: { version: string }): Nim {
  const version = versionOf(options);
  const active = new Set<() => void>();
  let disposed = false;
  clients++;

  function stop() {
    for (const abort of active) abort();
  }

  return {
    stop,
    dispose() {
      if (disposed) return;
      disposed = true;
      stop();
      clients--;
      release();
    },
    async run(source, options) {
      if (disposed) throw new NimPlayError('DISPOSED', 'This NimPlay client has been disposed.');
      const { stdin, signal, onProgress } = runOptions(source, options);
      if (signal?.aborted) throw aborted();
      const installation = compiler(version);
      const job = installation.fork();
      let previous: Progress | undefined;
      function notify() {
        if (!onProgress || !active.has(abort)) return;
        const next = progress(job);
        if (
          !next ||
          (previous?.stage === next.stage &&
            previous.loadedBytes === next.loadedBytes &&
            previous.totalBytes === next.totalBytes)
        )
          return;
        previous = next;
        try {
          onProgress({ ...next });
        } catch {
          // A callback belongs to the host and must not interrupt shared downloads.
        }
      }

      let interrupt!: (error: Error) => void;
      const cancelled = new Promise<never>((_, reject) => {
        interrupt = reject;
      });
      function cancel(error: Error) {
        if (!active.delete(abort)) return;
        interrupt(error);
        job.request?.abort();
      }
      function abort() {
        cancel(aborted());
      }

      signal?.addEventListener('abort', abort, { once: true });
      const timer = window.setTimeout(
        () => cancel(new NimPlayError('TIMEOUT', 'NimPlay run timed out.')),
        180000,
      );
      active.add(abort);
      running.add(notify);
      async function execute() {
        try {
          // Queue nested calls from onProgress behind calls already made.
          await Promise.resolve();
          if (!active.has(abort)) return;
          return await job.start(source, 'run', '', { cases: [{ input: stdin }] });
        } finally {
          // Cancellation settles the public call before a cache rollback can finish.
          running.delete(notify);
          release();
        }
      }
      try {
        const result = await Promise.race([execute(), cancelled]);
        if (!result) throw failure(job.failure);
        return publicResult(installation.version, result);
      } finally {
        active.delete(abort);
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    },
  };
}
