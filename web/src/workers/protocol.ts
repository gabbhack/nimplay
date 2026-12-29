import type { CompilerSpec } from '../domain/compiler.ts';
import type { parseFlags } from '../domain/flags.ts';
import type { Pane, RunSnapshot } from '../domain/project.ts';

export const protocol = 1;

// eslint-disable-next-line no-control-regex -- Remove terminal colour escapes from compiler and formatter diagnostics.
export const ansiColor = /\x1b\[[0-9;]*m/g;

type Linux = NonNullable<Pane['linux']>;
export interface RunInput {
  linux?: (Pick<Linux, 'mode'> & Partial<Linux>) | undefined;
  modules?: RunSnapshot['modules'];
  cases?: RunSnapshot['cases'] | undefined;
  packages?: RunSnapshot['packages'];
  target?: string;
}

export type WorkerRequest =
  | {
      version: typeof protocol;
      type: 'compile';
      payload: Pick<CompilerSpec, 'engine' | 'bridgeVersion' | 'packageC'> & {
        source: string;
        format: string;
        files: Record<string, ArrayBuffer>;
        options: ReturnType<typeof parseFlags>;
        project: RunInput;
      };
    }
  | { version: typeof protocol; type: 'format'; source: string; retry: string[] }
  | {
      version: typeof protocol;
      type: 'input';
      key?: string;
      down?: boolean;
      x?: number;
      y?: number;
      button?: string;
    };

export const stages = ['Checking', 'Compiling', 'Optimizing', 'Starting display', 'Running'] as const;

export interface RuntimeRequest {
  version: typeof protocol;
  type: 'prepared';
  program: ArrayBuffer;
  stdin: string;
}
