import { comparable } from '../domain/diff.ts';
import { mb, asError, type RunJob } from '../application/run-job.ts';
import {
  type Installation,
  catalog,
  downloadSize,
  cacheChanges,
  refreshCache,
} from '../infrastructure/compiler-cache.ts';
import { examples, initExamples, clearLesson } from './examples.ts';
import { normalizeFlags } from '../domain/flags.ts';
import { type RunResult, initInput, renderRuntime } from './runtime.ts';
import { devices } from './linux.ts';
import { formatDocument } from './format.ts';
import { highlight } from './highlight.ts';
import { createDiff, type DiffPane, type DiffControls } from './diff.ts';
import { initNavigation } from './navigation.ts';
import { initCommands, initEmbed, embedded } from './commands.ts';
import { type Pane, captureProject, toPortableState, toRunInput } from '../domain/project.ts';
import { readLink, validateState, shareURL } from '../infrastructure/share.ts';
import {
  initPackages,
  selectPackages,
  packageNames,
  packageSnapshot,
  packageLocks,
} from './package-selection.svelte.ts';
import { runtime } from '../application/runtime.ts';
import { createEditor, type SourceLocation } from './editor.ts';
import { element } from './dom.ts';
import { historyEntry, type projectStorage, type ProjectCommands } from '../infrastructure/projects.ts';
import type { ScanCommands } from './regression.ts';

type Link = Awaited<ReturnType<typeof readLink>>;
type Editor = ReturnType<typeof createEditor>;
type Diagnostic = RunResult['diagnostics'][number] & { location?: SourceLocation | undefined };
interface DisplayResult extends RunResult {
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

export interface PlaygroundPane extends DiffPane {
  compiler: RunJob | MissingCompiler;
  format: string;
  formats: string[];
  unavailable: string;
  flags: string;
  inherit: boolean;
  target: string;
  linux: Pane['linux'];
  saved: string | undefined;
  result: DisplayResult | null;
  drawn?: DisplayResult | null;
}

type View = 'editor' | 'results';
export interface PlaygroundState {
  rows: ReturnType<typeof paneState>[];
  flags: string;
  groups: [string, Installation[]][];
  limit: number;
  failure: string;
  title: string;
  label: string;
  running: boolean;
  batch: boolean;
  disabled: boolean;
  ready: boolean;
  projectsReady: boolean;
  compare: boolean;
  diff: boolean;
}
type Manage = (compilers: Installation[], panes: PlaygroundPane[]) => void;
type Notify = Pick<Editor, 'notice'>;
export interface Controls {
  compilersView: { open: Manage; refresh: Manage; fail(message: string): void };
  projectsView: { init(commands: ProjectCommands & Notify): ReturnType<typeof projectStorage> };
  regressionView: {
    init(commands: ScanCommands & Notify & Pick<Editor, 'copy'> & { compilers: Installation[] }): () => void;
  };
  flagDialog: { open(pane: PlaygroundPane | undefined, flags: string): void; close(): void };
  editorHost: HTMLElement;
  ui: DiffControls & { readonly diff: boolean; view(name: View): void; render(state: PlaygroundState): void };
  signal: AbortSignal;
}

export type Actions = ReturnType<typeof start>;

function available(pane: PlaygroundPane): pane is PlaygroundPane & { compiler: RunJob } {
  return !!pane.compiler.installation;
}

function paneState(pane: PlaygroundPane, flags: string, stale: boolean) {
  const { compiler, format, linux, result, unavailable, target, saved, inherit, formats } = pane;
  const c = compiler.installation ? compiler : undefined;
  return {
    pane,
    compiler,
    format,
    linux,
    result,
    unavailable,
    target,
    saved,
    inherit,
    formats,
    stage: c?.stage,
    size: c?.transferSize || c?.size || 0,
    bytes: c?.bytes || 0,
    status: c?.status,
    error: c?.error,
    complete: c?.complete,
    partial: c?.partial,
    stale,
    missing: unavailable || !available(pane) ? 0 : downloadSize([pane]),
    local: pane.flags,
    flags,
  };
}

export function start({
  compilersView,
  projectsView,
  regressionView,
  editorHost,
  flagDialog,
  ui,
  signal,
}: Controls) {
  const {
    editor,
    project,
    notice,
    sourceLocation,
    runtimeLocation,
    showProblem,
    clearProblem,
    copy,
    destroy,
  } = createEditor(editorHost, examples.squares);
  const panes: PlaygroundPane[] = [];
  const { clearHighlights, renderDiff, advance, scroll, redraw } = createDiff(panes, update, ui);
  const formatNames: Record<string, string> = {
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
  const limit = 6;
  const input = initInput(() => {
    clearProblem();
    revised();
  });
  let cleanInputs = '[]';
  let compilers: Installation[] = [],
    revision = 0,
    batch: AbortController | null = null,
    frame = 0,
    projects: ReturnType<typeof projectStorage> | undefined,
    applying = false,
    closeRegression: (() => void) | undefined;

  function view(name: View) {
    ui.view(name);
    if (name === 'editor') editor.refresh();
  }

  let flags = '',
    cleanFlags = '',
    paneEdits = false;
  function effective(pane: Pick<PlaygroundPane, 'inherit' | 'flags'>, global = flags) {
    return [pane.inherit && global, pane.flags].filter(Boolean).join(' ');
  }
  function layout() {
    return panes.map(({ compiler, format, flags, inherit, target, linux }) => ({
      id: compiler.id,
      format,
      flags,
      inherit,
      target,
      linux,
      revision: compiler.revision,
    }));
  }
  function editFlags(pane?: PlaygroundPane) {
    flagDialog.open(pane, flags);
  }
  function applyFlags(editing: PlaygroundPane | undefined, value: string, inherit: boolean) {
    const text = normalizeFlags(value);
    if (editing) normalizeFlags(effective({ flags: text, inherit }));
    else {
      const configured = savedLayout ?? (panes.length ? panes : selected);
      for (const pane of configured) normalizeFlags(effective(pane, text));
    }
    if (editing) {
      if (editing.flags !== text || editing.inherit !== inherit) {
        paneEdits = true;
        projects?.changed();
        editing.flags = text;
        editing.inherit = inherit;
        savedLayout = null;
        clearProblem();
        render();
      }
    } else if (text !== flags) {
      flags = text;
      projects?.changed();
      clearProblem();
      render();
    }
  }

  function capture() {
    return captureProject(
      {
        ...project.snapshot(),
        selected: panes.length ? layout() : selected,
        flags,
        packages: packageNames(),
        locks: packageLocks(),
        inputs: input.snapshot(),
      },
      packageSnapshot(),
    );
  }

  function getState() {
    return toPortableState(capture());
  }

  async function share() {
    try {
      await copy(await shareURL(getState()), 'Link copied');
    } catch (error) {
      notice(asError(error).message);
    }
  }
  function refreshDownloads(event?: MessageEvent<Parameters<typeof refreshCache>[1]>) {
    // Keep the last known inventory if storage becomes unavailable.
    refreshCache(compilers, event?.data)
      .then(update)
      .catch(() => {});
  }
  function manage() {
    compilersView.open(compilers, panes);
    refreshDownloads();
  }
  if (cacheChanges) cacheChanges.onmessage = refreshDownloads;

  // Adapt inherited settings when choosing a different compiler. Explicit
  // settings from a project or link must not silently switch targets.
  function inheritedLinux(compiler: RunJob | Installation, linux: Pane['linux']): Pane['linux'] {
    if (!linux || !compiler.supportsLinux) return;
    return compiler.threads ? linux : { ...linux, mode: 'single' };
  }

  function nextCompiler() {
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

  function current(pane: PlaygroundPane, result: DisplayResult | null) {
    return result && result.revision === revision && result.flags === effective(pane);
  }

  let groups: PlaygroundState['groups'] = [],
    scrollToLast = false,
    failure = '';
  function update() {
    // Network chunks may arrive hundreds of times per second.
    if (frame || signal.aborted || applying) return;
    frame = requestAnimationFrame(render);
  }

  function render() {
    cancelAnimationFrame(frame);
    frame = 0;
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
    const first = panes[0]?.result;
    const rows = panes.map((p) => paneState(p, effective(p), !!p.result && !current(p, p.result)));
    ui.render({
      rows,
      flags,
      groups,
      limit,
      failure,
      title,
      label,
      running: !!running,
      batch: !!batch,
      disabled: !panes.length || (!running && blocked),
      ready: !!compilers.length,
      projectsReady: !!projects,
      compare: !batch && panes.length < limit && !!nextCompiler(),
      diff: !!first && panes.slice(1).some((p) => comparable(first, p.result ?? undefined)),
    });
    for (const { pane, stale } of rows) {
      renderOutput(pane, ui.diff ? first : null);
      if (pane.result && pane.el)
        for (const link of pane.el.querySelectorAll<HTMLButtonElement>('button.issue')) link.disabled = stale;
    }
    if (scrollToLast) {
      panes.at(-1)?.el?.scrollIntoView({ block: 'nearest' });
      scrollToLast = false;
    }
    compilersView.refresh(compilers, panes);
  }

  function refreshFormats(pane: PlaygroundPane, switching = false) {
    const { compiler } = pane;
    pane.formats = compiler.installation ? ['run', ...compiler.formats] : [];
    // Adapt only a previously valid format on an explicit compiler switch.
    if (switching && !pane.unavailable && !pane.formats.includes(pane.format)) pane.format = 'run';
    pane.unavailable = !compiler.installation
      ? `${compiler.id} is unavailable. Choose another compiler.`
      : !pane.formats.includes(pane.format)
        ? `${compiler.name} cannot generate ${pane.format}. Choose another format or compiler.`
        : '';
  }

  function addPane(
    compiler: Installation | RunJob | undefined,
    format = 'run',
    { id = '', flags = '', inherit = true, target = '', linux, revision: saved }: Partial<Pane> = {},
  ) {
    if ((!compiler && !id) || panes.length >= limit) return;
    const pane: PlaygroundPane = {
      compiler: compiler?.fork() ?? { id, name: id, label: id, revision: saved },
      formats: [],
      unavailable: '',
      result: null,
      format,
      flags,
      inherit,
      target,
      linux,
      saved,
    };
    refreshFormats(pane);
    panes.push(pane);
    update();
  }

  function layoutChanged() {
    projects?.changed();
    savedLayout = null;
  }

  function configure(
    pane: PlaygroundPane,
    settings: Partial<Pick<PlaygroundPane, 'format' | 'target' | 'linux' | 'saved'>> & { compiler?: RunJob },
  ) {
    if (!pane.el) return;
    layoutChanged();
    if (!settings.compiler && !settings.format) paneEdits = true;
    Object.assign(pane, settings);
    element('.target', HTMLInputElement, pane.el).setCustomValidity('');
    if (!('target' in settings)) element('canvas', HTMLCanvasElement, pane.el).hidden = true;
    refreshFormats(pane, !!settings.compiler);
    pane.result = null;
    if (pane.compiler.installation) pane.compiler.failure = null;
    clearProblem();
    render();
  }

  function switchCompiler(pane: PlaygroundPane, id: string) {
    const compiler = compilers.find((c) => c.id === id)?.fork();
    if (!compiler) return;
    configure(pane, { compiler, saved: undefined, linux: inheritedLinux(compiler, pane.linux) });
  }

  function duplicate(pane: PlaygroundPane, compiler?: Installation) {
    if (!compiler && !pane.compiler.installation) return;
    layoutChanged();
    addPane(
      compiler ?? pane.compiler.installation,
      pane.format,
      compiler ? { ...pane, linux: inheritedLinux(compiler, pane.linux) } : pane,
    );
    scrollToLast = true;
    render();
  }

  function remove(pane: PlaygroundPane) {
    layoutChanged();
    pane.compiler.request?.abort();
    clearHighlights(pane);
    panes.splice(panes.indexOf(pane), 1);
    clearProblem();
    render();
  }

  function runOne(pane: PlaygroundPane) {
    if (pane.compiler.stage) pane.compiler.request?.abort();
    else void execute(pane, snapshot(), revision);
  }

  function copyOutput(result: DisplayResult | null) {
    if (!result) return;
    const { diagnostics, stderr, output, format, code } = result;
    if (format !== 'run' && !code) return void copy(output, `${formatNames[format] ?? format} copied`);
    const separator = stderr && output && !stderr.endsWith('\n') ? '\n' : '';
    void copy([...diagnostics.map(formatIssue), stderr + separator + output].join('\n'), 'Output copied');
  }

  function formatIssue(issue: Diagnostic) {
    const file = issue.file.startsWith('/packages/')
      ? issue.file.slice(1)
      : issue.file.startsWith('/tmp/')
        ? issue.file.slice(5)
        : (issue.file.split('/').pop() ?? issue.file);
    return `${file}:${issue.line}:${issue.column} ${issue.level}: ${issue.message}`;
  }

  function nifDownload(nif: Blob, escaped?: boolean) {
    const row = document.createElement('div');
    row.className = 'nif-file';
    const save = document.createElement('button');
    save.textContent = 'Download NIF';
    save.onclick = () => {
      const link = document.createElement('a');
      link.download = 'main.nif';
      link.href = URL.createObjectURL(nif);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    row.append(save);
    if (escaped) row.append('Not UTF-8. Showing escaped bytes; offsets refer to the original file.');
    return row;
  }

  function renderOutput(pane: PlaygroundPane, first?: DisplayResult | null) {
    const { el, result } = pane;
    if (!el) return;
    const reference = first && result && first !== result && comparable(first, result) ? first.output : null;
    // Runs publish immutable results. Progress, editor changes and other panes'
    // completions should not rebuild this output or disturb its scroll position.
    if (pane.drawn === result && pane.reference === reference) return;
    clearHighlights(pane);
    pane.reference = reference;
    if (pane.drawn !== result) {
      pane.drawn = result;
      renderRuntime(el, result);
      const output = element('.result', HTMLElement, el);
      if (!result) {
        pane.stdout = null;
        output.replaceChildren();
        return;
      }
      pane.stdout = document.createElement(result.format === 'run' || result.code ? 'div' : 'code');
      output.replaceChildren(renderMessages(pane, result), pane.stdout);
    }
    if (!result) return;
    renderDiff(pane, reference);
    if (pane.stdout?.tagName === 'CODE') {
      pane.highlight = highlight(pane.stdout, result.format, element('.output', HTMLElement, el));
    }
  }

  function renderMessages(pane: PlaygroundPane, result: DisplayResult) {
    const content = document.createDocumentFragment();
    function sourceLink(issue: Pick<Diagnostic, 'message' | 'location'>, text: string) {
      const active = issue.location && current(pane, result);
      const link = document.createElement(active ? 'button' : 'div');
      link.className = 'issue';
      link.textContent = text;
      if (active)
        link.onclick = () => {
          if (!current(pane, result)) return;
          view('editor');
          showProblem(pane.compiler.name, issue, true);
        };
      return link;
    }
    for (const issue of result.diagnostics) content.append(sourceLink(issue, formatIssue(issue)));
    if (result.stderr) {
      const log = document.createElement('div');
      log.className = 'stderr';
      const trace = result.runtime;
      if (trace) {
        log.append(
          result.stderr.slice(0, trace.index),
          sourceLink(trace, trace.text),
          result.stderr.slice(trace.index + trace.text.length),
        );
      } else log.textContent = result.stderr;
      content.append(log);
    }
    if (result.nif) content.append(nifDownload(result.nif, result.escaped));
    else if (result.escaped) content.append('Non-UTF-8 stdout. Showing escaped bytes.');
    return content;
  }

  function revised() {
    if (!applying) projects?.changed();
    revision++;
    update();
  }
  editor.on('change', revised);
  editor.on('filesChanged', revised);

  // Snapshot once before entering the run queue, not when each slot opens.
  function snapshot() {
    return toRunInput(capture());
  }

  function regressionFlags() {
    const pane = panes.find((p) => p.compiler.engine === 'Nim');
    return pane ? effective(pane) : flags;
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
      update();
      return;
    }
    const options = effective(pane, flags);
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
    } finally {
      io?.close(!!result);
    }
    if (result) {
      const active = rev === revision && options === effective(pane);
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
      if (!batch && rev === revision) highlightError([pane]);
    }
    update();
  }

  function highlightError(list: PlaygroundPane[]) {
    for (const pane of list) {
      const { compiler, result } = pane;
      if (!current(pane, result)) continue;
      const error = result?.diagnostics.find((d) => d.level === 'Error' && d.location) || result?.runtime;
      if (error) {
        showProblem(compiler.name, error);
        return;
      }
    }
  }

  function stop() {
    batch?.abort();
    for (const pane of panes) pane.compiler.request?.abort();
  }

  async function run() {
    if (batch || panes.some((p) => p.compiler.stage)) {
      stop();
      return;
    }
    if (panes.some((p) => p.unavailable)) return;
    view('results');
    batch = new AbortController();
    const input = snapshot(),
      rev = revision;
    try {
      await Promise.all(panes.map((pane) => execute(pane, input, rev)));
    } finally {
      if (!batch.signal.aborted && rev === revision) highlightError(panes);
      batch = null;
      update();
    }
  }
  function shortcut(e: KeyboardEvent) {
    if (e.altKey && e.shiftKey && e.code === 'KeyF' && !document.querySelector('dialog[open]') && !e.repeat) {
      e.preventDefault();
      void formatDocument(editor, notice);
    }
    if (
      e.key === 'Enter' &&
      (e.ctrlKey || e.metaKey) &&
      !document.querySelector('dialog[open]') &&
      !e.repeat
    ) {
      e.preventDefault();
      element('#run').click();
    }
  }

  let currentUrl: string | undefined,
    position = 0,
    selected: Link['selected'] = [],
    savedLayout:
      (ReturnType<typeof layout>[number] & { engine: Installation['engine'] | undefined })[] | null = null;
  function loadPanes(layout: Pane[]) {
    panes.forEach(clearHighlights);
    panes.length = 0;
    for (const item of layout) {
      addPane(
        compilers.find((c) => c.id === item.id),
        item.format,
        item,
      );
    }
    if (!panes.length && packageNames().length) addPane(compilers.find((c) => c.engine === 'Nim'));
    if (!panes.length) {
      addPane(compilers[0]);
      addPane(compilers.find((c) => c.engine !== compilers[0]?.engine));
    }
    render();
  }

  // Only narrow the comparison for engine-specific examples. Restore the
  // original versions and formats unless the user has since changed the panes.
  function example(target: HTMLSelectElement) {
    const option = target.selectedOptions[0];
    const code = examples[target.value];
    if (!option || code === undefined) return;
    const engine = option.parentElement?.dataset.engine;
    if (engine) {
      savedLayout ??= layout().map((item, i) => ({ ...item, engine: panes[i]?.compiler.engine }));
      const formats = option.dataset.formats?.split(' ');
      const matching = savedLayout
        .filter((item) => item.engine === engine)
        .map((item) => ({
          ...item,
          format: formats && !formats.includes(item.format) ? 'run' : item.format,
          linux: option.dataset.runtime === 'wasi' ? undefined : item.linux,
        }));
      const first = compilers.find((c) => c.engine === engine);
      if (first) loadPanes(matching.length ? matching : [{ id: first.id, format: 'run' }]);
    } else if (savedLayout) {
      loadPanes(savedLayout);
      savedLayout = null;
    }
    project.show('main.nim');
    editor.setValue(code);
    target.value = '';
    editor.focus();
  }

  function wouldDiscard(link: Link) {
    const cases = JSON.stringify(input.snapshot());
    return (
      project.wouldDiscard(link.files) ||
      (cases !== cleanInputs && cases !== JSON.stringify(link.inputs)) ||
      (flags !== cleanFlags && flags !== link.flags) ||
      (paneEdits && JSON.stringify(layout()) !== JSON.stringify(link.selected))
    );
  }

  function applyState(link: Link) {
    closeRegression?.();
    applying = true;
    stop();
    flagDialog.close();
    clearLesson();
    paneEdits = false;
    input.reset(link.inputs);
    cleanInputs = JSON.stringify(link.inputs);
    cleanFlags = link.flags;
    flags = cleanFlags;
    savedLayout = null;
    project.reset(link.files);
    if (selectPackages(link.packages ?? (embedded ? [] : null), link.locks))
      notice('Open Packages to review unresolved dependencies.');
    selected = link.selected;
    if (compilers.length) loadPanes(selected);
    applying = false;
    if (!compilers.length) update();
    view('editor');
  }

  function loadState(state: unknown) {
    const link = validateState(state);
    if (wouldDiscard(link) && !confirm('Discard unsaved changes and open this project?')) return false;
    projects?.flush();
    currentUrl = location.href.split('#')[0];
    history.replaceState({ nimplayPosition: position }, '', currentUrl);
    projects?.openedLink();
    applyState(link);
    projects?.changed();
    return true;
  }

  async function navigate(): Promise<void> {
    // A cancelled Back/Forward returns to the current entry.
    const destination = location.href;
    const entry = historyEntry().nimplayPosition;
    if (destination === currentUrl && entry === position) {
      projects?.resumeAutosave();
      return;
    }
    const next = typeof entry === 'number' ? entry : currentUrl ? position + 1 : 0;
    let link;
    try {
      link = await readLink(location.hash, examples.squares);
    } catch {
      notice('Invalid share link');
    }
    if (signal.aborted || location.href !== destination || historyEntry().nimplayPosition !== entry) return;
    if (!link && !currentUrl && location.hash) {
      history.replaceState(history.state, '', location.href.split('#')[0]);
      return navigate();
    }
    let draft = projects?.readDraft(!currentUrl);
    if (draft) {
      try {
        link = validateState(JSON.parse(draft.text));
      } catch {
        draft = undefined;
        notice('Invalid local draft');
      }
    }
    if (!link || (wouldDiscard(link) && !confirm('Discard unsaved changes and open the shared code?'))) {
      if (currentUrl && position !== next) history.go(position - next);
      else {
        // Edits can precede the initial package and draft lookup.
        currentUrl ??= location.href.split('#')[0];
        history.replaceState({ nimplayPosition: position }, '', currentUrl);
        projects?.openedLink();
        projects?.changed();
      }
      return;
    }
    projects?.flush();
    currentUrl = destination;
    position = next;
    history.replaceState({ ...historyEntry(), nimplayPosition: position }, '');
    projects?.openedLink(draft);
    applyState(link);
  }
  async function load() {
    const aborted = () => signal.aborted;
    await initPackages(() => {
      clearProblem();
      revised();
    });
    if (aborted()) return;
    if (!embedded) {
      projects = projectsView.init({ getState, loadState, notice });
      update();
    }
    // Opening a named project can leave two entries with the same URL.
    window.addEventListener(
      'popstate',
      () => {
        if (location.href === currentUrl) void navigate();
      },
      { signal },
    );
    window.addEventListener('hashchange', () => void navigate(), { signal });
    await navigate();

    try {
      if (aborted()) return;
      const sharing = { share: () => shareURL(getState()), notice, signal };
      if (embedded) initEmbed(sharing);
      compilers = await catalog(update);
      if (aborted()) return;
      const choices = [...compilers].sort((a, b) => Number(!!b.revision) - Number(!!a.revision));
      const grouped = new Map<string, Installation[]>();
      for (const c of choices) {
        const name = c.revision ? 'Development' : c.name.slice(0, c.name.lastIndexOf('.'));
        const group = grouped.get(name) ?? [];
        group.push(c);
        grouped.set(name, group);
      }
      groups = [...grouped];
      initExamples(loadState, compilers);
      for (const group of document.querySelectorAll<HTMLOptGroupElement>('#examples [data-engine]')) {
        group.disabled = !compilers.some((c) => c.engine === group.dataset.engine);
      }
      loadPanes(selected);
      const navigation = initNavigation({
        editor,
        project,
        notice,
        compilers,
        view,
        current: () => panes[0]?.compiler ?? { id: '' },
      });
      initCommands({
        ...sharing,
        navigation,
        view,
        copy,
        format: () => formatDocument(editor, notice),
      });
      closeRegression = regressionView.init({
        compilers,
        copy,
        notice,
        snapshot: () => ({ ...snapshot(), flags: regressionFlags() }),
        issueLink: (ids, format) =>
          shareURL({
            ...getState(),
            flags: regressionFlags(),
            selected: ids.map((id) => ({
              id,
              format,
              revision: compilers.find((c) => c.id === id)?.revision,
            })),
          }),
      });
    } catch (error) {
      if (aborted()) return;
      failure = asError(error).message;
      update();
      compilersView.fail(failure);
      view('results');
    }
  }

  signal.addEventListener(
    'abort',
    () => {
      stop();
      if (cacheChanges) cacheChanges.onmessage = null;
      panes.forEach(clearHighlights);
      cancelAnimationFrame(frame);
      destroy();
      void runtime.dispose();
    },
    { once: true },
  );
  return {
    load,
    share,
    manage,
    run,
    shortcut,
    example,
    view,
    editFlags,
    applyFlags,
    formats: formatNames,
    switchCompiler,
    configure,
    duplicate,
    remove,
    runOne,
    copyOutput,
    compare: () => {
      if (panes[0]) duplicate(panes[0], nextCompiler());
    },
    advance,
    scroll,
    redraw,
    update,
  };
}
