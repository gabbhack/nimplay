import { SvelteMap } from 'svelte/reactivity';
import { openPackageStorage, type PackageStorage } from '../infrastructure/package-storage.ts';
import {
  canonicalSelection,
  compatiblePackages,
  packageKey,
  projectGraph,
  matchesRef,
  type InstalledGraph,
  type Registry,
  type Pins,
  type Roots,
} from '../domain/packages.ts';
import { packageLimit, validateLocks } from '../domain/selection.ts';

export const limitMessage = `More than ${packageLimit} packages including unresolved pins. Omit a package to use this selection.`;
export const label = (name: string, ref?: string) => (ref ? `${name}@${ref}` : name);

class PackageSelection {
  commit = $state.raw<PackageStorage['commit']>();
  storageWarning = $state('');
  stored = $state.raw<InstalledGraph>(new Map());
  temporary = $state.raw<InstalledGraph>(new Map());
  installed = $derived(compatiblePackages(new Map([...this.temporary, ...this.stored])));
  index = $state.raw<Registry>();
  roots = $state.raw<Roots>(new Map());
  locks = $state.raw<Pins>(new Map());
  labels = $state.raw(new Map<string, string>());
  conflict = $state('');
  graph = $derived(projectGraph(this.installed, this.roots, this.locks, !!this.index));
  changed: (() => void) | undefined;
  resetDialog: (() => void) | undefined;

  resolve() {
    this.conflict = '';
    if (this.index) {
      try {
        const { roots, locks, labels } = canonicalSelection(
          this.index,
          this.roots,
          this.locks,
          this.installed,
        );
        this.roots = roots;
        this.locks = locks;
        for (const [name, label] of labels) this.labels.set(name, label);
      } catch (e) {
        this.conflict = e instanceof Error ? e.message : String(e);
      }
    }
    if (!this.conflict) this.locks = this.graph.pins;
    return badge.unresolved;
  }

  omit(name: string) {
    const ref = this.roots.get(name);
    const next = new SvelteMap(this.roots);
    next.delete(name);
    this.roots = next;
    this.labels.delete(name);
    if (this.conflict) {
      // Other roots may still need this pin. Only drop it to resolve competing aliases.
      const canonical = (id: string) => this.index?.get(packageKey(id))?.name ?? packageKey(id);
      const alias = (id: string) => canonical(id) === canonical(name);
      if (!next.size) this.locks.clear();
      else if (
        [...next].some(([id, other]) => alias(id) && other !== ref) ||
        [...this.locks].some(([id, pin]) => alias(id) && pin !== this.locks.get(name))
      )
        this.locks.delete(name);
      this.resolve();
    } else this.locks = this.graph.pins;
    this.changed?.();
  }
}

export const selection = new PackageSelection();
const badge = $derived.by(() => {
  const { roots, locks, installed, conflict, graph } = selection;
  const absent = [...roots.keys()].filter(
    (name) => !installed.has(name) || (!locks.has(name) && !matchesRef(installed.get(name), roots.get(name))),
  );
  const conflicts = [...installed.values()]
    .filter((pkg) => locks.has(pkg.name) && pkg.sha !== locks.get(pkg.name))
    .map((pkg) => pkg.name);
  if (
    !conflict &&
    !graph.overLimit &&
    !absent.length &&
    !conflicts.length &&
    graph.active.length > graph.mounted.length
  ) {
    return { text: 'Unresolved', title: 'Open Packages to resolve package revisions.', unresolved: 1 };
  }
  const text = conflict
    ? 'Conflict'
    : graph.overLimit
      ? 'Over limit'
      : conflicts.length
        ? `${conflicts.length} mismatch${conflicts.length > 1 ? 'es' : ''}`
        : absent.length
          ? `${absent.length} missing`
          : graph.active.length || '';
  const title =
    conflict ||
    (graph.overLimit
      ? limitMessage
      : [
          conflicts.length && `Revision mismatch: ${conflicts.join(', ')}`,
          absent.length && `Not downloaded: ${absent.map((name) => label(name, roots.get(name))).join(', ')}`,
        ]
          .filter(Boolean)
          .join('\n') || 'Manage project packages');
  return { text, title, unresolved: conflict ? 1 : absent.length + conflicts.length };
});

export const packageButton = {
  get disabled() {
    return !selection.commit;
  },
  get hidden() {
    return selection.roots.size === 0;
  },
  get text() {
    return String(badge.text);
  },
  get title() {
    return badge.title;
  },
};

export async function initPackages(onChange: () => void, signal: AbortSignal) {
  const { initial, warning, commit, close } = await openPackageStorage();
  if (signal.aborted) {
    close();
    return;
  }
  selection.changed = onChange;
  selection.stored = initial;
  selection.storageWarning = warning ?? '';
  selection.commit = commit;
  signal.addEventListener(
    'abort',
    () => {
      close();
      selection.changed = undefined;
      selection.commit = undefined;
      selection.stored = new SvelteMap();
      selection.temporary = new SvelteMap();
    },
    { once: true },
  );
}

// Opening a link must never fetch, replace or delete package sources.
export function selectPackages(specs?: readonly string[] | null, revisions = {}) {
  selection.locks = new SvelteMap(Object.entries(validateLocks(revisions)));
  selection.resetDialog?.();
  selection.labels = new SvelteMap();
  selection.roots = specs
    ? new SvelteMap(
        specs.map((spec) => {
          const [name = '', ref] = spec.split('@');
          return [name, ref];
        }),
      )
    : new SvelteMap(
        [...selection.installed.values()].filter((pkg) => pkg.direct).map((pkg) => [pkg.name, pkg.ref]),
      );
  return selection.resolve();
}

export function packageNames() {
  return [...selection.roots].map(([name, ref]) => label(name, ref));
}
export function packageLocks() {
  return Object.fromEntries(selection.locks);
}
export function packageSnapshot() {
  return selection.conflict ? [] : selection.graph.mounted;
}
