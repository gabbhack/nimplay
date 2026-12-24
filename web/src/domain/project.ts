import type { ProjectSelection } from './selection.ts';

export interface Input { input: string; expected?: string }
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

interface PackageFiles {
  name: string;
  sha?: string;
  files: { path: string; data: Blob }[];
}

export interface RunSnapshot {
  state: ProjectState;
  mounted: PackageFiles[];
}

export function captureProject(state: ProjectState, installed: PackageFiles[]): RunSnapshot {
  const mounted = installed.filter(pkg => !Object.hasOwn(state.locks, pkg.name) || state.locks[pkg.name] === pkg.sha);
  return { state, mounted };
}

export function toPortableState({ state }: RunSnapshot) {
  return state;
}

export function toRunInput({ state: { source, modules, flags, inputs }, mounted }: RunSnapshot) {
  return { source, modules, flags, cases: inputs, packages: mounted };
}

export const maxCases = 16, maxLength = 16384;

// One plain stdin entry, or a list of tests (including expected empty output).
export function validateInputs(cases: unknown = []): Input[] {
  const valid = (value: unknown) => typeof value === 'string' && value.length <= maxLength;
  if (!Array.isArray(cases) || cases.length > maxCases ||
      cases.some(item => !valid(item?.input) ||
        !(valid(item.expected) || (cases.length === 1 && item.expected === undefined)))) {
    throw Error('Invalid input or test cases.');
  }
  return cases;
}

export const main = 'main.nim';
const maxFiles = 64;
const modulePath = /^(?:[A-Za-z]\w*\/)*[A-Za-z]\w*\.nim$/;

export function checkName(name: unknown, docs: ReadonlyMap<string, unknown>) {
  if (typeof name !== 'string' || name.length > 200 || !modulePath.test(name)) {
    throw Error('Use a relative module name, for example helpers.nim or lib/mathutils.nim.');
  }
  if (docs.has(name)) throw Error('This file already exists.');
  if (docs.size >= maxFiles) throw Error(`Projects can have up to ${maxFiles} files.`);
}

// Validate the entire untrusted fragment before replacing any open document.
export function readProject(source: unknown, modules: unknown) {
  if (typeof source !== 'string' || !Array.isArray(modules)) throw Error('Invalid project.');
  const files = new Map([[main, source]]);
  for (const pair of modules) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[1] !== 'string') throw Error('Invalid module.');
    checkName(pair[0], files);
    files.set(pair[0], pair[1]);
  }
  return files;
}
