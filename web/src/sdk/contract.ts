import { validateInputs } from '../domain/project.ts';
import { stableVersion } from '../infrastructure/catalog.ts';
import type { WorkerResult } from '../infrastructure/worker-replies.ts';
import { record } from '../workers/requests.ts';
import type { ErrorCode, Progress, RunOptions, RunResult } from './types.ts';

export class NimPlayError extends Error {
  override readonly name = 'NimPlayError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function invalid(): never {
  throw new NimPlayError('INVALID_ARGUMENT', 'Invalid NimPlay arguments.');
}

export function versionOf(options: unknown) {
  if (!record(options) || Object.keys(options).length !== 1 || !Object.hasOwn(options, 'version')) invalid();
  const version = options.version;
  if (typeof version !== 'string' || !stableVersion.test(version)) invalid();
  return version;
}

const sourceLimit = 1024 * 1024;
export function runOptions(source: unknown, options: unknown = {}) {
  if (
    typeof source !== 'string' ||
    source.length > sourceLimit ||
    new TextEncoder().encode(source).byteLength > sourceLimit ||
    !record(options) ||
    Object.keys(options).some((key) => key !== 'stdin' && key !== 'signal' && key !== 'onProgress')
  )
    invalid();
  const { stdin = '', signal, onProgress } = options;
  if (
    typeof stdin !== 'string' ||
    (signal !== undefined && !(signal instanceof AbortSignal)) ||
    (onProgress !== undefined && typeof onProgress !== 'function')
  )
    invalid();
  try {
    validateInputs([{ input: stdin }]);
  } catch {
    invalid();
  }
  return { stdin, signal, onProgress: onProgress as RunOptions['onProgress'] };
}

function allowed(url: URL) {
  return (
    !url.username &&
    !url.password &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  );
}

export function artifactBase(src: string, override: string | null) {
  try {
    const script = new URL(src);
    if (!allowed(script)) throw Error();
    if (override === null) return new URL('../../artifacts/sha256/', script);
    const base = new URL(override);
    // URL also normalizes missing slashes, which could silently change the requested directory.
    if (!allowed(base) || !/^https?:\/\/[^?#\s]+\/$/i.test(override)) throw Error();
    return base;
  } catch {
    throw new NimPlayError('UNAVAILABLE', 'NimPlay requires a valid HTTPS script and artifact directory.');
  }
}

const stages: Record<string, Progress['stage']> = {
  Queued: 'queued',
  Loading: 'loading',
  Downloading: 'downloading',
  Starting: 'starting',
  Checking: 'checking',
  Compiling: 'compiling',
  Running: 'running',
};
export function progress(job: { stage: string; bytes: number; transferSize: number }): Progress | undefined {
  const stage = stages[job.stage];
  if (!stage) return;
  return stage === 'downloading'
    ? { stage, loadedBytes: job.bytes, totalBytes: job.transferSize }
    : { stage };
}

export function publicResult(version: string, result: WorkerResult): RunResult {
  const { compiled, code, output, stderr, diagnostics, truncated, escaped, trap, compileMs, runMs } = result;
  return {
    version,
    compiled: compiled === true,
    exitCode: code,
    stdout: output,
    stderr,
    diagnostics: diagnostics.map(({ file, line, column, level, message }) => ({
      file: file === '/tmp/main.nim' ? 'main.nim' : file,
      line,
      column,
      level,
      message,
    })),
    truncated: truncated === true,
    escaped: escaped === true,
    ...(trap !== undefined && { trap }),
    ...(compileMs !== undefined && { compileMs }),
    ...(runMs !== undefined && { runMs }),
  };
}
