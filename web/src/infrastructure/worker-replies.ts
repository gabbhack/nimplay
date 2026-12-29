import { protocol, stages } from '../workers/protocol.ts';
import { denseArray, record, integer, optionalBoolean, optionalString } from '../workers/requests.ts';

export interface Frame {
  readonly width: 800;
  readonly height: 450;
  readonly data: Uint8Array | Uint8ClampedArray;
}

export interface Pcm {
  readonly frames: number;
  readonly format: { rate: number; channels: number; frameBytes: number };
  readonly data: Uint8Array;
}

type SymbolInfo = { name: string; kind: string };
export type WorkerResult = Readonly<{
  version: typeof protocol;
  type: 'result';
  format: string;
  code: number;
  output: string;
  stderr: string;
  diagnostics: readonly { file: string; line: number; column: number; level: string; message: string }[];
  compiled?: boolean | undefined;
  truncated?: boolean | undefined;
  escaped?: boolean | undefined;
  trap?: string | undefined;
  linux?: boolean | undefined;
  bridgeWarning?: string | undefined;
  inputIgnored?: boolean | undefined;
  compileMs?: number | undefined;
  runMs?: number | undefined;
  wasm?: Blob | undefined;
  nif?: Blob | undefined;
  imports?: readonly (SymbolInfo & { module: string })[] | undefined;
  exports?: readonly SymbolInfo[] | undefined;
  cases?:
    | readonly {
        input: string;
        expected: string;
        actual: string;
        code: number;
        trap?: string | undefined;
        escaped?: boolean | undefined;
      }[]
    | undefined;
}>;

export type WorkerReply =
  | WorkerResult
  | ({ readonly version: typeof protocol } & (
      | { type: 'stage'; stage: (typeof stages)[number] }
      | { type: 'frame'; frame: Frame }
      | { type: 'pcm'; pcm: Pcm }
      | { type: 'formatter-integrity'; key: string; reload: boolean }
      | { type: 'formatted'; output: string }
      | { type: 'error'; error: string }
    ));

function validPcm(pcm: unknown) {
  if (!record(pcm) || !record(pcm.format) || !(pcm.data instanceof Uint8Array)) return false;
  const { rate, channels, frameBytes } = pcm.format;
  return (
    integer(rate) &&
    integer(pcm.frames) &&
    pcm.frames >= 0 &&
    integer(channels) &&
    channels > 0 &&
    integer(frameBytes) &&
    (frameBytes === channels || frameBytes === 2 * channels) &&
    pcm.frames * frameBytes === pcm.data.byteLength
  );
}

function symbol(value: unknown) {
  return record(value) && typeof value.name === 'string' && typeof value.kind === 'string';
}

function result(value: Record<string, unknown>) {
  return (
    typeof value.format === 'string' &&
    integer(value.code) &&
    typeof value.output === 'string' &&
    typeof value.stderr === 'string' &&
    denseArray(value.diagnostics) &&
    value.diagnostics.every(
      (d) =>
        record(d) &&
        typeof d.file === 'string' &&
        integer(d.line) &&
        integer(d.column) &&
        typeof d.level === 'string' &&
        typeof d.message === 'string',
    ) &&
    optionalBoolean(value.compiled) &&
    optionalBoolean(value.truncated) &&
    optionalBoolean(value.escaped) &&
    optionalString(value.trap) &&
    optionalBoolean(value.linux) &&
    optionalString(value.bridgeWarning) &&
    optionalBoolean(value.inputIgnored) &&
    (value.compileMs === undefined || typeof value.compileMs === 'number') &&
    (value.runMs === undefined || typeof value.runMs === 'number') &&
    (value.wasm === undefined || value.wasm instanceof Blob) &&
    (value.nif === undefined || value.nif instanceof Blob) &&
    (value.imports === undefined ||
      (denseArray(value.imports) &&
        value.imports.every((item) => record(item) && typeof item.module === 'string' && symbol(item)))) &&
    (value.exports === undefined || (denseArray(value.exports) && value.exports.every(symbol))) &&
    (value.cases === undefined ||
      (denseArray(value.cases) &&
        value.cases.every(
          (item) =>
            record(item) &&
            typeof item.input === 'string' &&
            typeof item.expected === 'string' &&
            typeof item.actual === 'string' &&
            integer(item.code) &&
            optionalString(item.trap) &&
            optionalBoolean(item.escaped),
        )))
  );
}

export function isReply(value: unknown): value is WorkerReply {
  if (!record(value) || value.version !== protocol) return false;
  switch (value.type) {
    case 'stage':
      return stages.some((stage) => stage === value.stage);
    case 'frame': {
      const { frame } = value;
      return (
        record(frame) &&
        frame.width === 800 &&
        frame.height === 450 &&
        (frame.data instanceof Uint8Array || frame.data instanceof Uint8ClampedArray) &&
        frame.data.byteLength === 4 * frame.width * frame.height
      );
    }
    case 'pcm':
      return validPcm(value.pcm);
    case 'formatter-integrity':
      return (
        typeof value.key === 'string' &&
        /^[a-f0-9]{64}\/nimpretty\.(js|wasm)$/.test(value.key) &&
        typeof value.reload === 'boolean'
      );
    case 'formatted':
      return typeof value.output === 'string';
    case 'error':
      return typeof value.error === 'string';
    case 'result':
      return result(value);
    default:
      return false;
  }
}
