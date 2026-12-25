import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { protocol, stages, type WorkerRequest } from '../workers/protocol.ts';

const version = Schema.Literal(protocol);
const diagnostic = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
  column: Schema.Int,
  level: Schema.String,
  message: Schema.String,
});
const frame = Schema.Struct({
  width: Schema.Literal(800),
  height: Schema.Literal(450),
  data: Schema.Union(Schema.instanceOf(Uint8Array), Schema.instanceOf(Uint8ClampedArray)),
}).pipe(Schema.filter((f) => f.data.byteLength === 4 * f.width * f.height));
const pcm = Schema.Struct({
  frames: Schema.Int,
  data: Schema.instanceOf(Uint8Array),
  format: Schema.Struct({ rate: Schema.Int, channels: Schema.Int, frameBytes: Schema.Int }),
}).pipe(
  Schema.filter(
    (p) =>
      p.frames >= 0 &&
      p.format.channels > 0 &&
      [p.format.channels, 2 * p.format.channels].includes(p.format.frameBytes) &&
      p.frames * p.format.frameBytes === p.data.byteLength,
  ),
);
const result = Schema.Struct({
  version,
  type: Schema.Literal('result'),
  format: Schema.String,
  code: Schema.Int,
  output: Schema.String,
  stderr: Schema.String,
  diagnostics: Schema.Array(diagnostic),
  compiled: Schema.optional(Schema.Boolean),
  truncated: Schema.optional(Schema.Boolean),
  escaped: Schema.optional(Schema.Boolean),
  trap: Schema.optional(Schema.String),
  linux: Schema.optional(Schema.Boolean),
  inputIgnored: Schema.optional(Schema.Boolean),
  compileMs: Schema.optional(Schema.Number),
  runMs: Schema.optional(Schema.Number),
  wasm: Schema.optional(Schema.instanceOf(Blob)),
  nif: Schema.optional(Schema.instanceOf(Blob)),
  imports: Schema.optional(
    Schema.Array(Schema.Struct({ module: Schema.String, name: Schema.String, kind: Schema.String })),
  ),
  exports: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, kind: Schema.String }))),
  cases: Schema.optional(
    Schema.Array(
      Schema.Struct({
        input: Schema.String,
        expected: Schema.String,
        actual: Schema.String,
        code: Schema.Int,
        trap: Schema.optional(Schema.String),
        escaped: Schema.optional(Schema.Boolean),
      }),
    ),
  ),
});

export const isReply = Schema.is(
  Schema.Union(
    Schema.Struct({ version, type: Schema.Literal('stage'), stage: Schema.Literal(...stages) }),
    Schema.Struct({ version, type: Schema.Literal('frame'), frame }),
    Schema.Struct({ version, type: Schema.Literal('pcm'), pcm }),
    Schema.Struct({ version, type: Schema.Literal('formatted'), output: Schema.String }),
    Schema.Struct({ version, type: Schema.Literal('error'), error: Schema.String }),
    result,
  ),
);

type Input = Omit<Extract<WorkerRequest, { type: 'input' }>, 'version' | 'type'>;
type Compilation = Extract<WorkerRequest, { type: 'compile' }>;
export interface Devices {
  connect(worker: { postMessage: (input: Input) => void }): void;
  paint(pixels: typeof frame.Type): void;
  play(chunk: typeof pcm.Type): void;
}

// Worker termination is required even if a running WASM module stops yielding.
export class WorkerClient {
  private readonly worker: Worker;
  private timer: number | undefined;

  private constructor(formatter: boolean) {
    this.worker = formatter
      ? new Worker(new URL('../workers/format-worker.js', import.meta.url))
      : new Worker(new URL('../workers/worker.js', import.meta.url));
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
      Effect.async<typeof result.Type, Error>((resume) => {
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
