export interface Progress {
  stage: 'queued' | 'loading' | 'downloading' | 'starting' | 'checking' | 'compiling' | 'running';
  loadedBytes?: number;
  totalBytes?: number;
}

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  level: string;
  message: string;
}

export interface RunResult {
  version: string;
  compiled: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  diagnostics: readonly Diagnostic[];
  truncated: boolean;
  escaped: boolean;
  trap?: string;
  compileMs?: number;
  runMs?: number;
}

export interface RunOptions {
  stdin?: string | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: Progress) => void) | undefined;
}

export interface Nim {
  run(source: string, options?: RunOptions): Promise<RunResult>;
  stop(): void;
  dispose(): void;
}

export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'DISPOSED'
  | 'UNAVAILABLE'
  | 'PROTOCOL'
  | 'VERSION_UNAVAILABLE'
  | 'DOWNLOAD'
  | 'INTEGRITY'
  | 'TIMEOUT'
  | 'WORKER';

export interface NimPlayError extends Error {
  readonly name: 'NimPlayError';
  readonly code: ErrorCode;
}

export interface API {
  createNim(options: { version: string }): Nim;
  readonly NimPlayError: new (code: ErrorCode, message: string) => NimPlayError;
}
