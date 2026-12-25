import type { Lesson } from '../examples/index.ts';
import { createSubscriber, SvelteMap } from 'svelte/reactivity';
import { mb, type RunJob } from '../application/run-job.ts';
import { comparable } from '../domain/diff.ts';
import type { Pane } from '../domain/project.ts';
import { downloadSize, type Installation, type Update } from '../infrastructure/compiler-cache.ts';
import { PlaygroundPane } from './panes.svelte.ts';

function available(pane: PlaygroundPane): pane is PlaygroundPane & { compiler: RunJob } {
  return !!pane.compiler.installation;
}

export class Workspace {
  readonly limit = 6;
  readonly panes = $state<PlaygroundPane[]>([]);
  compilers = $state.raw<Installation[]>([]);
  flags = $state('');
  lesson = $state.raw<Lesson>();
  lessonOpen = $state(false);
  revision = $state(0);
  batch = $state.raw<AbortController | null>(null);
  failure = $state('');
  // Keep the editor inert during startup and while a failed share load awaits retry.
  restored = $state<boolean>();
  retryShare = $state<() => void>();
  ready = $derived(this.compilers.length > 0);

  // Only external job and cache events need a subscription. Coalesce network chunks per frame.
  private notify: Update | undefined;
  downloadsChanged: Update = (event) => this.notify?.(event);
  trackDownloads = createSubscriber((update) => {
    let frame = 0;
    this.notify = (event) => {
      if (event !== 'progress') {
        cancelAnimationFrame(frame);
        frame = 0;
        update();
        return;
      }
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    return () => {
      cancelAnimationFrame(frame);
      this.notify = undefined;
    };
  });

  developmentFirst = $derived(
    [...this.compilers].sort((a, b) => Number(!!b.revision) - Number(!!a.revision)),
  );
  groups = $derived.by(() => {
    const grouped = new SvelteMap<string, Installation[]>();
    for (const c of this.developmentFirst) {
      const name = c.revision ? 'Development' : c.name.slice(0, c.name.lastIndexOf('.'));
      const group = grouped.get(name) ?? [];
      group.push(c);
      grouped.set(name, group);
    }
    return [...grouped];
  });

  canDiff = $derived.by(() => {
    const first = this.panes[0]?.result;
    return !!first && this.panes.slice(1).some((p) => comparable(first, p.result ?? undefined));
  });
  compare = $derived(!this.batch && this.panes.length < this.limit && !!this.nextCompiler());
  toolbar = $derived.by(() => {
    const { panes, batch } = this;
    this.trackDownloads();
    const running = batch || panes.some((p) => p.compiler.stage);
    const blocked = panes.some((p) => p.unavailable);
    const missing = blocked ? 0 : downloadSize(panes.filter(available));
    const generating = panes.filter((p) => p.format !== 'run').length;
    const mixed = generating > 0 && generating < panes.length;
    const action = panes.every((p) => p.format === 'check')
      ? 'Check'
      : mixed
        ? 'Run & generate'
        : generating
          ? 'Generate'
          : 'Run';
    const title =
      blocked && !running
        ? 'Choose available compilers and output formats first'
        : `${running ? 'Stop' : action} (Ctrl / Cmd + Enter)`;
    const label = running
      ? 'Stop'
      : blocked
        ? 'Check panes'
        : missing
          ? `Download & ${mixed ? 'start' : action.toLowerCase()} · ${mb(missing)}`
          : panes.length > 1 && !mixed
            ? action + ' all'
            : action;

    return { title, label, running: !!running, disabled: !panes.length || (!running && blocked) };
  });

  nextCompiler() {
    const { compilers, panes } = this;
    this.trackDownloads();
    const format = panes[0]?.format ?? 'run';
    const compatible = compilers.filter((c) => format === 'run' || c.formats.includes(format));
    const available = compatible.filter((c) => !panes.some((p) => p.compiler.installation === c));
    if (panes[0]?.linux && format === 'run') {
      const threads = panes[0].linux.mode !== 'single';
      return (
        available.find((c) => c.supportsLinux && (!threads || c.threads)) || panes[0].compiler.installation
      );
    }
    const branch = (c: Pick<RunJob, 'id' | 'revision'>) =>
      c.revision ? c.id : c.id.slice(0, c.id.lastIndexOf('.'));
    return (
      available.find((c) => c.engine === 'Nimony' && !c.revision) ||
      available.find((c) => c.complete) ||
      available.find((c) => panes.every((p) => branch(p.compiler) !== branch(c))) ||
      available[0] ||
      compatible[0]
    );
  }

  layout() {
    return this.panes.map((pane) => pane.config());
  }

  load(layout: Pane[], packages: boolean) {
    const { compilers, panes } = this;
    panes.length = 0;
    for (const item of layout) {
      panes.push(
        new PlaygroundPane(
          this,
          compilers.find((c) => c.id === item.id),
          item,
        ),
      );
    }
    const add = (compiler?: Installation) => {
      if (compiler) panes.push(new PlaygroundPane(this, compiler, { id: compiler.id, format: 'run' }));
    };
    if (!panes.length && packages) add(compilers.find((c) => c.engine === 'Nim'));
    if (!panes.length) {
      add(compilers[0]);
      add(compilers.find((c) => c.engine !== compilers[0]?.engine));
    }
  }
}
