import type wabt from 'wabt';
import type { WorkerResult } from '../infrastructure/worker-replies.ts';

// Emscripten exposes these functions to the classic worker through importScripts.
export interface ToolFS {
  analyzePath(path: string): { exists: boolean };
  chdir(path: string): void;
  mkdir(path: string): void;
  mkdirTree(path: string): void;
  readdir(path: string): string[];
  readFile(path: string): Uint8Array<ArrayBuffer>;
  readFile(path: string, options: { encoding: 'utf8' }): string;
  stat(path: string): { size: number };
  symlink(path: string, link: string): void;
  utime(path: string, atime: number, mtime: number): void;
  writeFile(path: string, data: string | Uint8Array): void;
}

type Write = (bytes: Uint8Array) => void;

interface ToolOptions {
  wasmBinary: ArrayBuffer;
  thisProgram?: string;
  getPreloadedPackage?: () => ArrayBuffer;
  diagnostic?: (item: WorkerResult['diagnostics'][number]) => void;
  stdout?: (byte: number) => void;
  stderr?: (byte: number) => void;
  print?: (line: string) => void;
  printErr?: (line: string) => void;
}

export interface NimSources {
  header: Uint8Array;
  includes: Map<string, Uint8Array>;
  sources: Uint8Array[];
}

export type Execute = (input: Uint8Array, writeOutput: Write, testCase?: boolean) => Promise<number>;

type Display = (vm: unknown, wland: ArrayBuffer) => Promise<{ env: Record<string, string>; dispose(): void }>;

declare global {
  interface WorkerGlobalScope {
    readonly headless?: boolean;
    createTool: (options: ToolOptions) => Promise<{ FS: ToolFS; callMain(args: string[]): number }>;
    WabtModule: typeof wabt;
    nimDisplay: { start: Display };
    nimLinux: {
      build(
        input: NimSources,
        assets: Record<string, ArrayBuffer>,
        optimization: string,
        maxBuffer: number,
        writeError: Write,
        display: Display | null,
      ): Promise<{ run: Execute; stop(): Promise<void> } | null>;
    };
    nimWasi: {
      build(
        clang: WebAssembly.Module,
        lld: WebAssembly.Module,
        library: [string, Uint8Array][],
        sources: Uint8Array[],
        log: Write,
        optimization: string,
      ): Promise<Uint8Array<ArrayBuffer>>;
      run(program: WebAssembly.Module, out: Write, err: Write, input: Uint8Array): Promise<number>;
    };
  }
}
