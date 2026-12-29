import { protocol, type WorkerRequest } from '../workers/protocol.ts';
import { IntegrityError } from './catalog.ts';
import { isReply, type Frame, type Pcm, type WorkerResult } from './worker-replies.ts';

type Input = Omit<Extract<WorkerRequest, { type: 'input' }>, 'version' | 'type'>;
type Compilation = Extract<WorkerRequest, { type: 'compile' }>;
export interface Devices {
  connect(worker: { postMessage: (input: Input) => void }): void;
  paint(pixels: Frame): void;
  play(chunk: Pcm): void;
}

// Defined only for the standalone script. All executable bytes are pinned by its SRI.
declare const __NIMPLAY_SDK__: true;
declare const __NIMPLAY_WORKER__: string;
type Files = Compilation['payload']['files'];
interface Runtime {
  script: Blob;
  sha256: string;
}

function isRuntime(source: Files | Runtime): source is Runtime {
  return source.script instanceof Blob;
}

export class WorkerTimeoutError extends Error {}
export class WorkerProtocolError extends Error {}
export class WorkerUnavailableError extends Error {}

export function sdkWorkerBlob(files: Files, source: string) {
  const nim = files['nim.js'],
    wasi = files['wasi.js'];
  if (!(nim instanceof ArrayBuffer && wasi instanceof ArrayBuffer))
    throw new IntegrityError('Missing SDK worker component.');
  return new Blob([nim, '\n;\n', wasi, '\n;\n', source], { type: 'text/javascript' });
}

// Worker termination is required even if a running WASM module stops yielding.
export class WorkerClient {
  readonly worker: Worker;
  private timer: number | undefined;

  private constructor(files: Files | Runtime | undefined) {
    if (typeof __NIMPLAY_SDK__ !== 'undefined') {
      if (!files) throw new WorkerUnavailableError();
      const runtime = isRuntime(files);
      const url = URL.createObjectURL(runtime ? files.script : sdkWorkerBlob(files, __NIMPLAY_WORKER__));
      try {
        this.worker = new Worker(url, runtime ? { name: files.sha256 } : undefined);
      } finally {
        URL.revokeObjectURL(url);
      }
    } else {
      this.worker = files
        ? new Worker(new URL('../workers/worker.ts', import.meta.url))
        : new Worker(new URL('../workers/format-worker.ts', import.meta.url));
    }
  }

  static async run<A>(
    files: Files | Runtime | undefined,
    signal: AbortSignal,
    submit: (client: WorkerClient, finish: (result: A | Error) => void) => void,
  ) {
    signal.throwIfAborted();
    let client;
    try {
      client = new WorkerClient(files);
    } catch (error) {
      if (error instanceof IntegrityError) return error;
      return new WorkerUnavailableError(files ? 'Compiler worker unavailable.' : 'Formatter unavailable.');
    }
    try {
      return await new Promise<A | Error>((finish, reject) => {
        signal.onabort = () => reject(signal.reason instanceof Error ? signal.reason : Error('Aborted'));
        submit(client, finish);
      });
    } finally {
      signal.onabort = null;
      clearTimeout(client.timer);
      client.worker.onmessage = client.worker.onerror = client.worker.onmessageerror = null;
      client.worker.terminate();
    }
  }

  deadline(finish: (error: Error) => void, seconds = 30) {
    this.timer = window.setTimeout(
      () => finish(new WorkerTimeoutError(`Execution timed out after ${seconds} seconds.`)),
      seconds * 1000,
    );
  }

  // The formatter worker is disposable. Only the next explicit Format may bypass a bad HTTP response.
  private static readonly retryFormat = new Set<string>();

  static format(source: string, signal: AbortSignal) {
    return this.run<string>(undefined, signal, (client, finish) => {
      const unavailable = () => finish(Error('Formatter unavailable.'));
      client.timer = window.setTimeout(() => finish(Error('Formatting timed out.')), 30000);
      client.worker.onerror = client.worker.onmessageerror = unavailable;
      client.worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!isReply(data)) unavailable();
        else if (data.type === 'error') finish(Error(data.error));
        else if (data.type === 'formatter-integrity') {
          if (data.reload) this.retryFormat.add(data.key);
          else this.retryFormat.delete(data.key);
        } else if (data.type === 'formatted') finish(data.output);
        else unavailable();
      };
      client.worker.postMessage({
        version: protocol,
        type: 'format',
        source,
        retry: [...this.retryFormat],
      } satisfies WorkerRequest);
    });
  }

  static compile(
    payload: Compilation['payload'],
    transfer: ArrayBuffer[],
    signal: AbortSignal,
    progress: (stage: string) => void,
    devices?: Devices,
  ) {
    return this.run<WorkerResult>(payload.files, signal, (client, finish) => {
      const { worker } = client;
      const {
        project: { linux, cases, packages },
        format,
      } = payload;
      const fail = (message: string) => finish(Error(message));
      const incompatible = () =>
        finish(new WorkerProtocolError('Incompatible compiler worker. Reload the page.'));
      // Large GUI programs can embed several MiB in C. Extend only their startup.
      let startingDisplay = linux?.display;
      const large =
        startingDisplay &&
        packages &&
        packages.reduce((n, pkg) => n + pkg.files.reduce((sum, f) => sum + f.data.size, 0), 0) >=
          4 * 1024 * 1024;
      client.deadline(finish, large ? 120 : 30);
      worker.onerror = (event) => {
        event.preventDefault();
        fail(event.message || 'Compiler worker stopped.');
      };
      worker.onmessageerror = incompatible;
      worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!isReply(data)) {
          incompatible();
          return;
        }
        try {
          switch (data.type) {
            case 'error':
              fail(data.error);
              break;
            case 'frame':
              if (linux?.display) devices?.paint(data.frame);
              else incompatible();
              break;
            case 'pcm':
              if (linux?.audio) devices?.play(data.pcm);
              else incompatible();
              break;
            case 'result':
              if (data.format === format) finish(data);
              else incompatible();
              break;
            case 'stage':
              // Xwayland readiness starts one deadline shared by all cases.
              // Interactive programs keep running until exit or Stop.
              if (startingDisplay && data.stage === 'Running') {
                startingDisplay = false;
                clearTimeout(client.timer);
                if (cases?.[0]?.expected !== undefined) client.deadline(finish);
              }
              progress(data.stage);
              break;
            default:
              incompatible();
          }
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
      };
      devices?.connect({
        postMessage(input) {
          worker.postMessage({ ...input, version: protocol, type: 'input' } satisfies WorkerRequest);
        },
      });
      if (typeof __NIMPLAY_SDK__ !== 'undefined') {
        // Only private cache reads are transferable. Both scripts are already in the Blob.
        const { 'nim.js': nim, 'wasi.js': wasi, ...files } = payload.files;
        payload = { ...payload, files };
        transfer = transfer.filter((file) => file !== nim && file !== wasi);
      }
      // A stale run-only worker cannot see a source, files or job at the old location.
      worker.postMessage({ version: protocol, type: 'compile', payload } satisfies WorkerRequest, transfer);
    });
  }
}
