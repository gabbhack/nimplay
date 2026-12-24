import * as Effect from 'effect/Effect';
import { protocol, type WorkerRequest } from '../workers/protocol.ts';
import { isReply, type Frame, type Pcm, type WorkerResult } from './worker-replies.ts';

type Input = Omit<Extract<WorkerRequest, { type: 'input' }>, 'version' | 'type'>;
type Compilation = Extract<WorkerRequest, { type: 'compile' }>;
export interface Devices {
  connect(worker: { postMessage: (input: Input) => void }): void;
  paint(pixels: Frame): void;
  play(chunk: Pcm): void;
}

// Worker termination is required even if a running WASM module stops yielding.
export class WorkerClient {
  private readonly worker: Worker;
  private timer: number | undefined;

  private constructor(formatter: boolean) {
    this.worker = formatter
      ? new Worker(new URL('../workers/format-worker.ts', import.meta.url))
      : new Worker(new URL('../workers/worker.ts', import.meta.url));
  }

  private static open(formatter: boolean) {
    return Effect.acquireRelease(
      Effect.try({
        try: () => new WorkerClient(formatter),
        catch: () => Error(formatter ? 'Formatter unavailable.' : 'Compiler worker unavailable.'),
      }),
      (client) =>
        Effect.sync(() => {
          clearTimeout(client.timer);
          client.worker.onmessage = client.worker.onerror = client.worker.onmessageerror = null;
          client.worker.terminate();
        }),
    );
  }

  static format(source: string) {
    return Effect.flatMap(this.open(true), (client) =>
      Effect.async<string, Error>((resume) => {
        const unavailable = () => resume(Effect.fail(Error('Formatter unavailable.')));
        client.timer = window.setTimeout(() => resume(Effect.fail(Error('Formatting timed out.'))), 30000);
        client.worker.onerror = client.worker.onmessageerror = unavailable;
        client.worker.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (!isReply(data)) unavailable();
          else if (data.type === 'error') resume(Effect.fail(Error(data.error)));
          else if (data.type === 'formatted') resume(Effect.succeed(data.output));
          else unavailable();
        };
        client.worker.postMessage({ version: protocol, type: 'format', source } satisfies WorkerRequest);
      }),
    );
  }

  static compile(
    payload: Compilation['payload'],
    transfer: ArrayBuffer[],
    progress: (stage: string) => void,
    devices?: Devices,
  ) {
    return Effect.flatMap(this.open(false), (client) =>
      Effect.async<WorkerResult, Error>((resume) => {
        const { worker } = client;
        const {
          project: { linux, cases, packages },
          format,
        } = payload;
        const fail = (message: string) => resume(Effect.fail(Error(message)));
        const incompatible = () => fail('Incompatible compiler worker. Reload the page.');
        const deadline = (seconds: number) =>
          window.setTimeout(() => fail(`Execution timed out after ${seconds} seconds.`), seconds * 1000);
        // Large GUI programs can embed several MiB in C. Extend only their startup.
        let startingDisplay = linux?.display;
        const large =
          startingDisplay &&
          packages &&
          packages.reduce((n, pkg) => n + pkg.files.reduce((sum, f) => sum + f.data.size, 0), 0) >=
            4 * 1024 * 1024;
        client.timer = deadline(large ? 120 : 30);
        worker.onerror = (event) => fail(event.message || 'Compiler worker stopped.');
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
                if (data.format === format) resume(Effect.succeed(data));
                else incompatible();
                break;
              case 'stage':
                // Xwayland readiness starts one deadline shared by all cases.
                // Interactive programs keep running until exit or Stop.
                if (startingDisplay && data.stage === 'Running') {
                  startingDisplay = false;
                  clearTimeout(client.timer);
                  if (cases?.[0]?.expected !== undefined) client.timer = deadline(30);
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
        // A stale run-only worker cannot see a source, files or job at the old location.
        worker.postMessage({ version: protocol, type: 'compile', payload } satisfies WorkerRequest, transfer);
      }),
    );
  }
}
