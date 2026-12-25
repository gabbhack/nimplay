import type { PackageNode } from './packages.ts';
import type { ProjectSelection } from './selection.ts';

export interface Input {
  input: string;
  expected?: string;
}
export interface Pane {
  id: string;
  format: string;
  flags?: string;
  inherit?: boolean;
  target?: string;
  revision?: string | undefined;
  linux?: { mode: 'single' | 'threads' | 'smp'; display: boolean; audio: boolean } | undefined;
}

export interface ProjectState extends ProjectSelection {
  source: string;
  modules: [string, string][];
  flags: string;
  selected: Pane[];
  inputs: Input[];
}

type PackageFiles = Pick<PackageNode, 'name' | 'sha' | 'files'>;

export function toRunInput(
  { source, modules, flags, inputs, locks }: ProjectState,
  installed: PackageFiles[],
) {
  const packages = installed.filter((pkg) => !Object.hasOwn(locks, pkg.name) || locks[pkg.name] === pkg.sha);
  return { source, modules, flags, cases: inputs, packages };
}

export type RunSnapshot = ReturnType<typeof toRunInput>;

export const maxCases = 16,
  maxLength = 16384;

const array = (value: unknown): value is unknown[] => Array.isArray(value);

// One plain stdin entry, or a list of tests (including expected empty output).
export function validateInputs(cases: unknown = []): Input[] {
  const valid = (value: unknown) => typeof value === 'string' && value.length <= maxLength;
  if (
    !array(cases) ||
    cases.length > maxCases ||
    !cases.every((item): item is Input => {
      if (!item || typeof item !== 'object' || !('input' in item) || !valid(item.input)) return false;
      const expected = 'expected' in item ? item.expected : undefined;
      return valid(expected) || (cases.length === 1 && expected === undefined);
    })
  ) {
    throw Error('Invalid input or test cases.');
  }
  return cases;
}

export const main = 'main.nim';
export const maxFiles = 64;
const modulePath = /^(?:[A-Za-z]\w*\/)*[A-Za-z]\w*\.nim$/;

export function checkName(name: unknown, docs: ReadonlyMap<string, unknown>): asserts name is string {
  if (typeof name !== 'string' || name.length > 200 || !modulePath.test(name)) {
    throw Error('Use a relative module name, for example helpers.nim or lib/mathutils.nim.');
  }
  if (docs.has(name)) throw Error('This file already exists.');
  if (docs.size >= maxFiles) throw Error(`Projects can have up to ${maxFiles} files.`);
}

// Validate the entire untrusted fragment before replacing any open document.
export function readProject(source: unknown, modules: unknown) {
  if (typeof source !== 'string' || !array(modules)) throw Error('Invalid project.');
  const files = new Map([[main, source]]);
  for (const pair of modules) {
    if (!array(pair) || pair.length !== 2 || typeof pair[1] !== 'string') throw Error('Invalid module.');
    checkName(pair[0], files);
    files.set(pair[0], pair[1]);
  }
  return files;
}
