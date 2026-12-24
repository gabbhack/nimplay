import { asError } from '../application/run-job.ts';
import type { toRunInput } from '../domain/project.ts';
import type { createEditor } from './editor.ts';
import { element } from './dom.ts';
import { devices } from './linux.ts';
import { effectiveFlags, type PlaygroundPane } from './panes.svelte.ts';
import type { Workspace } from './workspace.svelte.ts';

export function createExecution(
  workspace: Workspace,
  editor: ReturnType<typeof createEditor>,
  snapshot: () => ReturnType<typeof toRunInput>,
  results: () => void,
) {
  const { panes } = workspace;
  const { clearProblem, showProblem, sourceLocation, runtimeLocation } = editor;
  function runOne(pane: PlaygroundPane) {
    if (pane.compiler.stage) pane.compiler.request?.abort();
    else void execute(pane, snapshot(), workspace.revision);
  }

  async function execute(
    pane: PlaygroundPane,
    { source, flags, modules, packages, cases }: ReturnType<typeof snapshot>,
    rev: number,
  ) {
    if (pane.unavailable || !pane.el || !pane.compiler.installation) return;
    pane.result = null;
    clearProblem();
    const { compiler, format } = pane;
    if ((format === 'macro' || format === 'arc') && !/^[a-z]\w{0,127}$/i.test(pane.target)) {
      const field = element('.target', HTMLInputElement, pane.el);
      field.setCustomValidity('Enter a macro or procedure name.');
      field.reportValidity();
      return;
    }
    const options = effectiveFlags(pane, flags);
    const linux = format === 'run' ? pane.linux : undefined;
    let result, io;
    try {
      io = devices(pane.el, linux);
      result = await compiler.start(
        source,
        format,
        options,
        { modules, packages, cases, target: pane.target, linux },
        io,
      );
    } catch (error) {
      compiler.failure = asError(error);
      workspace.downloadsChanged();
    } finally {
      io?.close(!!result);
    }
    if (result) {
      const active = rev === workspace.revision && options === pane.effective;
      const { stderr } = result;
      const diagnostics = result.diagnostics.map((issue) => ({
        ...issue,
        location: active ? sourceLocation(issue, stderr) : undefined,
      }));
      const trace =
        active &&
        format === 'run' &&
        compiler.engine === 'Nim' &&
        result.code &&
        !diagnostics.some((d) => d.level === 'Error')
          ? runtimeLocation(stderr)
          : undefined;
      pane.result = { ...result, diagnostics, runtime: trace, revision: rev, flags: options };
      // A faster worker must not determine which compiler's fix is shown.
      if (!workspace.batch && rev === workspace.revision) highlightError([pane]);
    }
  }

  function highlightError(list: PlaygroundPane[]) {
    for (const pane of list) {
      const { compiler, result } = pane;
      if (!result || pane.stale) continue;
      const error = result.diagnostics.find((d) => d.level === 'Error' && d.location) || result.runtime;
      if (error) {
        showProblem(compiler.name, error);
        return;
      }
    }
  }

  function stop() {
    workspace.batch?.abort();
    for (const pane of panes) pane.compiler.request?.abort();
  }

  async function run() {
    if (workspace.batch || panes.some((p) => p.compiler.stage)) {
      stop();
      return;
    }
    if (panes.some((p) => p.unavailable)) return;
    results();
    const batch = (workspace.batch = new AbortController());
    const input = snapshot(),
      rev = workspace.revision;
    try {
      await Promise.all(panes.map((pane) => execute(pane, input, rev)));
    } finally {
      if (!batch.signal.aborted && rev === workspace.revision) highlightError(panes);
      workspace.batch = null;
    }
  }

  return { run, runOne, stop };
}
