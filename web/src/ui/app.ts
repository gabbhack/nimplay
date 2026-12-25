import { tick } from 'svelte';
import { asError, smp } from '../application/run-job.ts';
import { type Installation, catalog, cacheChanges, refreshCache } from '../infrastructure/compiler-cache.ts';
import { examples, type Example, type Group } from '../examples/index.ts';
import { normalizeFlags } from '../domain/flags.ts';
import { formatDocument } from './format.ts';
import type { DiffControls } from './diff.ts';
import { initNavigation } from './navigation.ts';
import { initCommands, embedded, embedCode } from './commands.ts';
import { type Pane, type ProjectState, toRunInput } from '../domain/project.ts';
import { shareURL } from '../infrastructure/share.ts';
import { initPackages, packageNames, packageSnapshot, packageLocks } from './package-selection.svelte.ts';
import { createEditor } from './editor.ts';
import { element } from './dom.ts';
import type { projectStorage, ProjectCommands } from '../infrastructure/projects.ts';
import type { ScanCommands } from './regression.ts';
import type { Workspace } from './workspace.svelte.ts';
import { effectiveFlags, inheritedLinux, PlaygroundPane, type Diagnostic } from './panes.svelte.ts';
import type { ProgramInputs } from './inputs.svelte.ts';
import { createExecution } from './execution.ts';
import { createOutput } from './output.ts';
import { projectHistory } from './history.ts';

type Editor = ReturnType<typeof createEditor>;
type View = 'editor' | 'results';
type Notify = Pick<Editor, 'notice'>;
export interface Controls {
  workspace: Workspace;
  input: ProgramInputs;
  projectsView: { init(commands: ProjectCommands & Notify): ReturnType<typeof projectStorage> };
  regressionView: {
    init(commands: ScanCommands & Notify & Pick<Editor, 'copy'> & { compilers: Installation[] }): () => void;
  };
  flagDialog: { open(pane: PlaygroundPane | undefined, flags: string): void; close(): void };
  editorHost: HTMLElement;
  ui: DiffControls & { readonly diff: boolean; view(name: View): void };
  signal: AbortSignal;
}

export type Actions = ReturnType<typeof start>;

export function start({
  workspace,
  input,
  projectsView,
  regressionView,
  editorHost,
  flagDialog,
  ui,
  signal,
}: Controls) {
  const client = createEditor(editorHost, examples.squares);
  const { editor, project, notice, showProblem, clearProblem, copy, destroy } = client;
  const { panes } = workspace;
  const output = createOutput(panes, ui, copy);
  const { run, runOne, stop } = createExecution(workspace, client, snapshot, () => view('results'));
  let applying = false,
    closeRegression: (() => void) | undefined;
  let savedLayout: (Pane & { engine: Installation['engine'] | undefined })[] | null = null;
  const history = projectHistory(
    workspace,
    client,
    input,
    signal,
    () => {
      closeRegression?.();
      applying = true;
      stop();
      flagDialog.close();
      workspace.lesson = undefined;
      savedLayout = null;
    },
    () => {
      applying = false;
      view('editor');
    },
  );

  function revised() {
    if (!applying) history.changed();
    workspace.revision++;
  }
  function changed() {
    clearProblem();
    revised();
  }
  input.changed = changed;
  editor.on('change', revised);
  editor.on('filesChanged', revised);

  function view(name: View) {
    ui.view(name);
    if (name === 'editor') editor.refresh();
  }

  function editFlags(pane?: PlaygroundPane) {
    flagDialog.open(pane, workspace.flags);
  }
  function applyFlags(editing: PlaygroundPane | undefined, value: string, inherit: boolean) {
    const text = normalizeFlags(value);
    if (editing) {
      normalizeFlags(effectiveFlags({ flags: text, inherit }, workspace.flags));
      if (editing.flags === text && editing.inherit === inherit) return;
      editing.flags = text;
      editing.inherit = inherit;
      savedLayout = null;
    } else {
      if (text === workspace.flags) return;
      for (const pane of savedLayout ?? history.selection()) {
        normalizeFlags(effectiveFlags({ flags: pane.flags ?? '', inherit: pane.inherit ?? true }, text));
      }
      workspace.flags = text;
    }
    history.changed();
    clearProblem();
  }

  function getState(selected = history.selection()): ProjectState {
    return {
      ...project.snapshot(),
      selected,
      flags: workspace.flags,
      packages: packageNames(),
      locks: packageLocks(),
      inputs: input.snapshot(),
    };
  }

  function projectLink(legacy = false, request = signal) {
    if (!workspace.restored) throw Error('Wait for the project to load.');
    return shareURL(getState(), location.href, { legacy, signal: request });
  }
  async function openExample() {
    let tab: Window | null = null;
    try {
      tab = window.open();
      if (!tab) throw Error('Allow popups or use Share to copy a link.');
      tab.opener = null;
      tab.location.replace(await projectLink());
    } catch (error) {
      tab?.close();
      notice(asError(error).message);
    }
  }

  let sharing: AbortController | undefined;
  async function copyProject(kind: 'link' | 'legacy' | 'embed') {
    sharing?.abort();
    const request = (sharing = new AbortController());
    try {
      const link = await projectLink(kind === 'legacy', request.signal);
      if (request.signal.aborted) return;
      if (kind === 'embed') await copy(embedCode(link), 'Embed code copied');
      else await copy(link, 'Link copied');
    } catch (error) {
      if (!request.signal.aborted) notice(asError(error).message);
    } finally {
      if (sharing === request) sharing = undefined;
    }
  }
  function refreshDownloads(event?: MessageEvent<Parameters<typeof refreshCache>[1]>) {
    // Keep the last known inventory if storage becomes unavailable.
    refreshCache(workspace.compilers, event?.data)
      .then(() => workspace.downloadsChanged())
      .catch(() => {});
  }

  if (cacheChanges) cacheChanges.onmessage = refreshDownloads;
  function layoutChanged() {
    history.changed();
    savedLayout = null;
  }

  function configure(
    pane: PlaygroundPane,
    settings: Partial<Pick<PlaygroundPane, 'format' | 'target' | 'linux'>> & { compiler?: Installation },
  ) {
    if (!pane.el) return;
    if (settings.compiler) pane.switchTo(settings.compiler);
    else Object.assign(pane, settings);
    layoutChanged();
    element('.target', HTMLInputElement, pane.el).setCustomValidity('');
    if (!('target' in settings)) element('canvas', HTMLCanvasElement, pane.el).hidden = true;
    pane.result = null;
    if (pane.compiler.installation) pane.compiler.failure = null;
    workspace.downloadsChanged();
    clearProblem();
  }

  function switchCompiler(pane: PlaygroundPane, id: string) {
    const compiler = workspace.compilers.find((c) => c.id === id);
    if (compiler) configure(pane, { compiler });
  }

  function duplicate(pane: PlaygroundPane, compiler?: Installation) {
    const chosen = compiler ?? pane.compiler.installation;
    if (!chosen || panes.length >= workspace.limit) return;
    const settings = pane.config();
    if (compiler) {
      settings.id = compiler.id;
      settings.revision = compiler.revision;
      settings.linux = inheritedLinux(compiler, pane.linux);
    }
    const next = new PlaygroundPane(workspace, chosen, settings);
    panes.push(next);
    layoutChanged();
    void tick().then(() => next.el?.scrollIntoView({ block: 'nearest' }));
  }

  function remove(pane: PlaygroundPane) {
    layoutChanged();
    pane.compiler.request?.abort();
    panes.splice(panes.indexOf(pane), 1);
    clearProblem();
  }

  function showIssue(pane: PlaygroundPane, issue: Pick<Diagnostic, 'message' | 'location'>) {
    if (pane.stale) return;
    view('editor');
    showProblem(pane.compiler.name, issue, true);
  }
  // Snapshot once before entering the run queue, not when each slot opens.
  function snapshot() {
    return toRunInput(getState(), packageSnapshot());
  }

  function regressionFlags() {
    const pane = panes.find((p) => p.compiler.engine === 'Nim');
    return pane?.effective ?? workspace.flags;
  }

  function shortcut(e: KeyboardEvent) {
    if (workspace.restored === undefined) return;
    if (e.altKey && e.shiftKey && e.code === 'KeyF' && !document.querySelector('dialog[open]') && !e.repeat) {
      e.preventDefault();
      void formatDocument(editor, notice, signal);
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

  // Only narrow the comparison for engine-specific examples. Restore the
  // original versions and formats unless the user has since changed the panes.
  function example(item: Example, engine: Group['engine']) {
    const { compilers } = workspace;
    const { source, modules = [], packages = [], flags = '', selected } = item;
    if (selected) {
      // Only adapt tutorials on hosts without cross-origin isolation.
      const panes = selected.map((pane) =>
        !smp && pane.linux?.mode === 'smp' ? { ...pane, linux: { ...pane.linux, mode: 'threads' } } : pane,
      );
      return history.loadState({ source, modules, packages, flags, selected: panes });
    }
    if (engine) {
      savedLayout ??= workspace.layout().map((item, i) => ({ ...item, engine: panes[i]?.compiler.engine }));
      const runtime = item.runtime;
      const formats = item.formats?.split(' ');
      const matching = savedLayout
        .filter((item) => item.engine === engine)
        .map((item) => ({
          ...item,
          format: formats && !formats.includes(item.format) ? 'run' : item.format,
          linux: runtime === 'wasi' ? undefined : item.linux,
        }));
      const first = compilers.find((c) => c.engine === engine);
      if (first) workspace.load(matching.length ? matching : [{ id: first.id, format: 'run' }], false);
    } else if (savedLayout) {
      workspace.load(savedLayout, false);
      savedLayout = null;
    }
    project.show('main.nim');
    editor.setValue(source);
    editor.focus();
    return true;
  }

  async function load() {
    const aborted = () => signal.aborted;
    await initPackages(changed, signal);
    if (aborted()) return;
    const { loadState } = history;
    await history.restore(embedded ? undefined : projectsView.init({ getState, loadState, notice }));
    try {
      if (aborted()) return;
      const navigation = initNavigation({
        editor,
        project,
        notice,
        compilers: () => workspace.compilers,
        view,
        current: () => panes[0]?.compiler ?? { id: '' },
      });
      initCommands({
        embed: () => copyProject('embed'),
        signal,
        navigation,
        view,
        format: () => formatDocument(editor, notice, signal),
      });
      const compilers = await catalog(workspace.downloadsChanged);
      if (aborted()) return;
      workspace.compilers = compilers;
      history.loadPanes();
      closeRegression = regressionView.init({
        compilers,
        copy,
        notice,
        snapshot(selected) {
          const state = getState(selected);
          state.flags = regressionFlags();
          // The report rewrites v and o after the scan identifies the changed pair.
          return {
            input: toRunInput(state, packageSnapshot()),
            link: shareURL(state, location.href, { legacy: true }),
          };
        },
      });
    } catch (error) {
      if (aborted()) return;
      workspace.failure = asError(error).message;
      view('results');
    }
  }

  signal.addEventListener(
    'abort',
    () => {
      sharing?.abort();
      stop();
      for (const item of workspace.compilers[0]?.store.inventory ?? []) item.request?.abort();
      if (cacheChanges) cacheChanges.onmessage = null;
      destroy();
    },
    { once: true },
  );

  return {
    load,
    openExample,
    share: (event: MouseEvent) => copyProject(event.shiftKey ? 'legacy' : 'link'),
    refreshDownloads,
    run,
    shortcut,
    example,
    view,
    editFlags,
    applyFlags,
    switchCompiler,
    configure,
    duplicate,
    remove,
    runOne,
    showIssue,
    ...output,
    compare: () => {
      if (panes[0]) duplicate(panes[0], workspace.nextCompiler());
    },
  };
}
