import * as Schema from 'effect/Schema';
import { protocol, stages } from '../workers/protocol.ts';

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
  bridgeWarning: Schema.optional(Schema.String),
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

const reply = Schema.Union(
  Schema.Struct({ version, type: Schema.Literal('stage'), stage: Schema.Literal(...stages) }),
  Schema.Struct({ version, type: Schema.Literal('frame'), frame }),
  Schema.Struct({ version, type: Schema.Literal('pcm'), pcm }),
  Schema.Struct({ version, type: Schema.Literal('formatted'), output: Schema.String }),
  Schema.Struct({ version, type: Schema.Literal('error'), error: Schema.String }),
  result,
);

export const isReply = Schema.is(reply);
export type WorkerReply = typeof reply.Type;
export type WorkerResult = typeof result.Type;
export type Frame = typeof frame.Type;
export type Pcm = typeof pcm.Type;
