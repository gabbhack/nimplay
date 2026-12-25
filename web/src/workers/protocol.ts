import type { parseFlags } from '../domain/flags.ts';
import type { Pane, RunSnapshot } from '../domain/project.ts';

export const protocol = 1;

export interface RunInput {
  linux?: Pane['linux'];
  modules?: RunSnapshot['state']['modules'];
  cases?: RunSnapshot['state']['inputs'] | undefined;
  packages?: RunSnapshot['mounted'];
  target?: string;
}

export type WorkerRequest =
  | { version: typeof protocol; type: 'compile'; payload: {
      engine: 'Nim' | 'Nimony'; source: string; format: string;
      files: Record<string, ArrayBuffer>; options: ReturnType<typeof parseFlags>; project: RunInput;
    } }
  | { version: typeof protocol; type: 'format'; source: string }
  | { version: typeof protocol; type: 'input'; key?: string; down?: boolean; x?: number; y?: number; button?: string };

export const stages = ['Checking', 'Compiling', 'Optimizing', 'Starting display', 'Running'] as const;
