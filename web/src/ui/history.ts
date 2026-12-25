import { examples } from '../examples/index.ts';
import { readLink, ShareCodecUnavailable, validateState } from '../infrastructure/share.ts';
import { historyEntry, type projectStorage } from '../infrastructure/projects.ts';
import type { Workspace } from './workspace.svelte.ts';
import type { createEditor } from './editor.ts';
import type { ProgramInputs } from './inputs.svelte.ts';
import { packageLocks, packageNames, selectPackages } from './package-selection.svelte.ts';
import { embedded } from './commands.ts';

type Link = Awaited<ReturnType<typeof readLink>>;

function dependencies(names: readonly string[] | null, locks: Record<string, string>) {
  return JSON.stringify([names, Object.entries(locks).sort()]);
}

export function projectHistory(
  workspace: Workspace,
  { project, notice }: ReturnType<typeof createEditor>,
  input: ProgramInputs,
  signal: AbortSignal,
  beforeOpen: () => void,
  afterOpen: () => void,
) {
  let currentUrl: string | undefined,
    editorPosition = 0,
    entryPosition = -1,
    navigation = 0,
    selected: Link['selected'] = [],
    finishRestore: (() => void) | undefined,
    projects: ReturnType<typeof projectStorage> | undefined;
  const selection = () => (workspace.panes.length ? workspace.layout() : selected);
  function settings() {
    return {
      inputs: JSON.stringify(input.snapshot()),
      flags: workspace.flags,
      packages: dependencies(packageNames(), packageLocks()),
      panes: JSON.stringify(selection()),
    };
  }
  let baseline = settings();
  function wouldDiscard(link?: Link) {
    const current = settings();
    return (
      project.wouldDiscard(link?.files) ||
      (current.inputs !== baseline.inputs && current.inputs !== JSON.stringify(link?.inputs)) ||
      (current.flags !== baseline.flags && current.flags !== link?.flags) ||
      (current.packages !== baseline.packages &&
        (!link || current.packages !== dependencies(link.packages, link.locks))) ||
      (current.panes !== baseline.panes && current.panes !== JSON.stringify(link?.selected))
    );
  }

  function restored() {
    workspace.retryShare = undefined;
    workspace.restored = true;
    finishRestore?.();
    finishRestore = undefined;
  }

  function loadPanes() {
    workspace.load(selected, !!packageNames().length);
    baseline.panes = JSON.stringify(selection());
  }

  function applyState(link: Link) {
    beforeOpen();
    input.reset(link.inputs);
    workspace.flags = link.flags;
    project.reset(link.files);
    if (selectPackages(link.packages ?? (embedded ? [] : null), link.locks))
      notice('Open Packages to review unresolved dependencies.');
    selected = link.selected;
    if (workspace.ready) loadPanes();
    baseline = settings();
    restored();
    afterOpen();
  }

  function loadState(state: unknown) {
    const link = validateState(state);
    if (wouldDiscard(link) && !confirm('Discard unsaved changes and open this project?')) return false;
    navigation++;
    projects?.flush();
    currentUrl = location.href.split('#')[0];
    editorPosition = entryPosition;
    history.replaceState({ nimplayPosition: editorPosition }, '', currentUrl);
    projects?.openedLink();
    applyState(link);
    projects?.changed();
    return true;
  }

  function cancelNavigation(next: number) {
    if (currentUrl && editorPosition !== next) {
      history.go(editorPosition - next);
      return;
    }
    // Edits can precede the initial package and draft lookup.
    currentUrl ??= location.href.split('#')[0];
    editorPosition = entryPosition;
    history.replaceState({ nimplayPosition: editorPosition }, '', currentUrl);
    projects?.openedLink();
    projects?.changed();
    restored();
  }

  async function navigate(): Promise<void> {
    // Back and Forward can revisit the same URL and position before its first decode finishes.
    const visit = ++navigation;
    workspace.retryShare = undefined;
    const destination = location.href;
    // An import can replace this entry before its link opens, even if the codec never loads.
    const entry = historyEntry();
    const next = typeof entry.nimplayPosition === 'number' ? entry.nimplayPosition : entryPosition + 1;
    entryPosition = next;
    if (entry.nimplayPosition !== next) history.replaceState({ ...entry, nimplayPosition: next }, '');
    // A cancelled Back/Forward returns to the current entry.
    if (destination === currentUrl && next === editorPosition) {
      projects?.attachDraft();
      restored();
      return;
    }
    if (currentUrl) workspace.restored = false;
    let link,
      unavailable = false;
    try {
      link = await readLink(location.hash, examples.squares, signal);
    } catch (error) {
      unavailable = error instanceof ShareCodecUnavailable;
    }
    if (
      visit !== navigation ||
      signal.aborted ||
      location.href !== destination ||
      historyEntry().nimplayPosition !== next
    )
      return;
    if (!link && !unavailable) {
      notice('Invalid share link');
      if (!currentUrl && location.hash) {
        history.replaceState(history.state, '', location.href.split('#')[0]);
        return navigate();
      }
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
    if (!link && unavailable) {
      // Keep the destination intact for reload. Never attach the old editor to this URL.
      projects?.flush();
      workspace.restored = undefined;
      workspace.retryShare = () => {
        if (!wouldDiscard() || confirm('Discard unsaved changes and reload the shared project?'))
          location.reload();
        else cancelNavigation(next);
      };
      return;
    }
    if (!link || (wouldDiscard(link) && !confirm('Discard unsaved changes and open the shared code?'))) {
      cancelNavigation(next);
      return;
    }
    projects?.flush();
    currentUrl = destination;
    editorPosition = next;
    projects?.openedLink(draft);
    applyState(link);
  }

  function restore(storage?: ReturnType<typeof projectStorage>) {
    projects = storage;
    // A newer hash or an imported file can finish startup before the initial link.
    return new Promise<void>((resolve, reject) => {
      finishRestore = resolve;
      signal.addEventListener('abort', () => resolve(), { once: true });
      function visit() {
        void navigate().catch(reject);
      }
      // Opening a named project can leave two entries with the same URL.
      window.addEventListener(
        'popstate',
        () => {
          if (location.href === currentUrl) visit();
        },
        { signal },
      );
      window.addEventListener('hashchange', visit, { signal });
      visit();
    });
  }
  function changed() {
    // Reserve a draft key only after reading the initial history entry.
    if (currentUrl) projects?.changed();
  }
  return { loadState, restore, selection, loadPanes, changed };
}
