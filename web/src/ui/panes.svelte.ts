import { downloadSize, type Installation } from '../infrastructure/compiler-cache.ts';
import type { RunJob } from '../application/run-job.ts';
import type { Pane } from '../domain/project.ts';
import type { DiffPane } from './diff.ts';
import type { createEditor, SourceLocation } from './editor.ts';
import type { WorkerResult } from '../infrastructure/worker-replies.ts';
import type { Workspace } from './workspace.svelte.ts';

type Editor = ReturnType<typeof createEditor>;
export type Diagnostic = WorkerResult['diagnostics'][number] & { location?: SourceLocation | undefined };
export interface DisplayResult extends WorkerResult {
  revision: number;
  flags: string;
  diagnostics: Diagnostic[];
  runtime: ReturnType<Editor['runtimeLocation']>;
}

type MissingCompiler = Pick<RunJob, 'id' | 'name' | 'label' | 'revision'> & {
  installation?: undefined;
  engine?: undefined;
  stage?: undefined;
  request?: undefined;
  supportsLinux?: undefined;
  threads?: undefined;
};

export const formatNames: Record<string, string> = {
  run: 'Run',
  c: 'C',
  cpp: 'C++',
  llvm: 'LLVM IR',
  nif: 'NIF',
  js: 'JS',
  wasm: 'WASM',
  wat: 'WAT',
  check: 'Check',
  macro: 'Expand Macro',
  arc: 'Expand ARC',
  ast: 'AST',
  typed: 'Typed AST',
};
// Adapt inherited settings when choosing a different compiler. Explicit
// settings from a project or link must not silently switch targets.
export function inheritedLinux(compiler: RunJob | Installation, linux: Pane['linux']): Pane['linux'] {
  if (!linux || !compiler.supportsLinux) return;
  return compiler.threads ? linux : { ...linux, mode: 'single' };
}

export class PlaygroundPane implements DiffPane {
  compiler: RunJob | MissingCompiler;
  format = $state('run');
  flags = $state('');
  inherit = $state(true);
  target = $state('');
  linux = $state.raw<Pane['linux']>();
  saved = $state<string>();
  result = $state.raw<DisplayResult | null>(null);
  el = $state.raw<HTMLElement | null>(null);
  stdout = $state.raw<HTMLElement | null>(null);
  reference?: string | null | undefined;
  highlight?: DiffPane['highlight'];
  diff?: NonNullable<DiffPane['diff']> | null;
  drawn?: DisplayResult | null;

  constructor(
    readonly workspace: Workspace,
    compiler: Installation | undefined,
    settings: Pane,
  ) {
    const { id, revision, format, flags, inherit, target, linux } = settings;
    this.compiler = $state.raw(compiler?.fork() ?? { id, name: id, label: id, revision });
    this.format = format;
    this.flags = flags ?? '';
    this.inherit = inherit ?? true;
    this.target = target ?? '';
    this.linux = linux;
    this.saved = revision;
  }

  formats = $derived.by(() => (this.compiler.installation ? ['run', ...this.compiler.formats] : []));
  unavailable = $derived.by(() =>
    !this.compiler.installation
      ? `${this.compiler.id} is unavailable. Choose another compiler.`
      : !this.formats.includes(this.format)
        ? `${this.compiler.name} cannot generate ${this.format}. Choose another format or compiler.`
        : '',
  );

  effective = $derived.by(() => effectiveFlags(this, this.workspace.flags));
  stale = $derived.by(
    () =>
      !!this.result &&
      (this.result.revision !== this.workspace.revision || this.result.flags !== this.effective),
  );
  progress = $derived.by(() => {
    this.workspace.trackDownloads();
    const c = this.compiler.installation ? this.compiler : undefined;
    return {
      stage: c?.stage,
      size: c?.transferSize || c?.size || 0,
      bytes: c?.bytes || 0,
      status: c?.status,
      error: c?.error,
      complete: c?.complete,
      partial: c?.partial,
      missing:
        c && !this.unavailable ? downloadSize([{ compiler: c, format: this.format, linux: this.linux }]) : 0,
    };
  });

  config(): Pane {
    const { compiler, format, flags, inherit, target, linux, saved } = this;
    return { id: compiler.id, format, flags, inherit, target, revision: saved ?? compiler.revision, linux };
  }

  switchTo(compiler: Installation) {
    const adapt = !this.unavailable;
    this.compiler = compiler.fork();
    this.saved = undefined;
    this.linux = inheritedLinux(compiler, this.linux);
    if (adapt && !this.formats.includes(this.format)) this.format = 'run';
  }
}

export function effectiveFlags(pane: Pick<PlaygroundPane, 'inherit' | 'flags'>, global: string) {
  return [pane.inherit && global, pane.flags].filter(Boolean).join(' ');
}
