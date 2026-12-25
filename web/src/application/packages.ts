import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import { packageLimit } from '../domain/selection.ts';
import {
  install,
  remove,
  dependency,
  externalIndex,
  canonicalSelection,
  matchesRef,
  checkLimits,
  compatiblePackages,
  projectGraph,
  PackageFailure,
  type Registry,
  type PackageEntry,
  type InstalledGraph,
  type Roots,
  type Pins,
} from '../domain/packages.ts';
import type { Metadata } from '../domain/package-resources.ts';
import type { registry, sources } from '../infrastructure/package-files.ts';
import type { PackageStorage } from '../infrastructure/package-storage.ts';

export const RegistryService = Context.GenericTag<typeof registry>('PackageRegistry');
export const Transport = Context.GenericTag<typeof sources>('PackageTransport');
export const Storage = Context.GenericTag<PackageStorage>('PackageStorage');

export const initialPackages = Effect.map(Storage, (db) => {
  // Transfer ownership so the runtime cannot retain removed package blobs.
  const initial = db.initial;
  db.initial = new Map();
  return { stored: initial, storageWarning: db.warning ?? '' };
});
export const loadRegistry = Effect.flatMap(RegistryService, (load) =>
  Effect.tryPromise({ try: (signal) => load(signal), catch: failure }),
);

interface Selection {
  roots: Roots;
  locks: Pins;
}
interface Cache {
  stored: InstalledGraph;
  temporary: InstalledGraph;
}
interface Change extends Selection, Cache {
  installed: InstalledGraph;
  index: Registry | undefined;
  item: PackageEntry;
  replace: boolean;
  progress: (text: string) => void;
  approve: (parent: string, repos: string[]) => boolean;
}

function failure(error: unknown): PackageFailure {
  if (error instanceof PackageFailure) return error;
  return new PackageFailure(
    error instanceof Error ? error.message : String(error),
    error instanceof TypeError ? 'Retry' : 'Notice',
  );
}

function packageFailure(name: string, error: unknown) {
  const { message, action } = failure(error);
  return new PackageFailure(`${name}: ${message}`, action);
}

// Read manifests and metadata for every dependency before fetching file bodies.
async function resolvePackages(
  { index, installed, item, progress, roots, locks, approve }: Change,
  sources: typeof Transport.Service,
  signal: AbortSignal,
) {
  if (!index) throw new PackageFailure('Open Packages and load the registry before downloading.', 'Retry');
  const additions: InstalledGraph<Metadata> = new Map();
  const downloads = [];
  const pending = new Set([item]),
    external = externalIndex(installed, roots, locks);
  for (const dep of pending) {
    const { name, repo } = dep;
    const ref = roots.get(name),
      revision = locks.get(name);
    if (dep !== item && installed.has(name)) {
      if (ref && !revision && !matchesRef(installed.get(name), ref))
        throw new PackageFailure(`Replace ${name} with ${ref} first.`, 'Replace');
      continue;
    }
    try {
      progress(`Reading ${name}…`);
      const { sha, requires, files, size, root, read, skipped } = await sources(dep, signal, revision, ref);
      const dependencies = [],
        unlisted = [];
      for (const request of requires) {
        const target = dependency(index, request, external);
        const cached = installed.get(target.name);
        if (
          cached &&
          (cached.external || target.external) &&
          cached.repo?.toLowerCase() !== target.repo?.toLowerCase()
        ) {
          throw Error(`Remove the conflicting cached dependency first: ${target.name}`);
        }
        if (!cached && target.external && !pending.has(target)) {
          if (!target.repo) throw Error(`Missing repository for ${target.name}`);
          unlisted.push(target.repo);
        }
        dependencies.push(target.name);
        pending.add(target);
      }
      if (pending.size > packageLimit)
        throw new PackageFailure(`Package limit: more than ${packageLimit} dependencies.`, 'Omit');
      if (unlisted.length && !approve(name, unlisted))
        throw Error('Unregistered GitHub dependencies were not approved.');
      // A pinned tree resolves directly. Its accompanying tag was never verified.
      const pkg = {
        name,
        repo,
        external: dep.external,
        ref: revision ? undefined : ref,
        sha,
        size,
        files,
        dependencies,
        skipped,
      };
      additions.set(name, pkg);
      downloads.push({ pkg, root, read });
    } catch (error) {
      throw packageFailure(name, error);
    }
  }
  return { additions, downloads };
}

function checkPlan(graph: InstalledGraph<unknown>, selection: Selection, registryLoaded = true) {
  checkLimits(graph);
  const available = compatiblePackages(graph);
  const { overLimit, pins } = projectGraph(available, selection.roots, selection.locks, registryLoaded);
  if (overLimit)
    throw new PackageFailure(`Package limit: ${packageLimit} packages including unresolved pins.`, 'Omit');
  return pins;
}

async function commit(
  storage: PackageStorage,
  change: Change,
  plan: Selection,
  signal: AbortSignal,
  additions?: InstalledGraph,
): Promise<Cache & Selection> {
  const {
    item: { name },
    stored,
    installed,
    temporary,
    roots,
    locks,
    replace,
  } = change;
  const previous = installed.get(name);
  const local = additions ? temporary : remove(temporary, name, roots);
  if (!additions && !stored.has(name)) return { stored, temporary: local, ...plan };

  // Never write a reference to a tab-only package into the shared cache.
  const tabOnly =
    (replace && !stored.has(name)) ||
    (additions &&
      [...additions.values()].some((pkg) =>
        pkg.dependencies.some((dep) => temporary.has(dep) && !stored.has(dep)),
      ));
  let committed = plan;
  const next =
    !tabOnly &&
    (await storage.commit((latest) => {
      try {
        const current = compatiblePackages(latest).get(name);
        if (
          (replace || !additions) &&
          (!current || current.ref !== previous?.ref || current.sha !== previous?.sha)
        ) {
          throw new PackageFailure(`${name} changed in another tab. Check the installed revision.`, 'Retry');
        }
        const graph = additions
          ? install(latest, name, additions, replace, roots, locks)
          : remove(latest, name, roots);
        const combined = new Map([...local, ...graph]);
        // Another tab can supply the first installed spelling of an external pin.
        if (change.index) {
          const visible = compatiblePackages(combined);
          const { roots, locks } = canonicalSelection(change.index, plan.roots, plan.locks, visible);
          committed = { roots, locks };
        }
        if (additions) committed = { roots: committed.roots, locks: checkPlan(combined, committed) };
        else checkLimits(combined);
        return graph;
      } catch (error) {
        // Retry against the current graph if another tab removed a dependency.
        throw Object.assign(failure(error), { latest });
      }
    }, signal));
  if (next) return { stored: next, temporary: local, ...committed };
  if (!additions)
    throw new PackageFailure(`Could not remove ${name} from storage. Retry removal.`, 'RetryRemoval');
  if (replace && stored.has(name))
    throw new PackageFailure(`Could not replace ${name} in storage. Retry replacement.`, 'Replace');
  const fallback = install(temporary, name, new Map([...installed, ...additions]), replace, roots, locks);
  return {
    stored,
    temporary: fallback,
    roots: plan.roots,
    locks: checkPlan(new Map([...fallback, ...stored]), plan),
  };
}

export function changePackage(change: Change) {
  return Effect.gen(function* () {
    const db = yield* Storage;
    const {
      item: { name },
      installed,
      roots,
      locks,
      replace,
      progress,
    } = change;
    const cached = installed.get(name);
    const selected = new Map(roots);
    if (roots.has(name) && cached && !replace) {
      selected.delete(name);
      const cache = yield* Effect.tryPromise({
        try: (signal) => commit(db, change, { roots: selected, locks }, signal),
        catch: failure,
      });
      const graph = compatiblePackages(new Map([...cache.temporary, ...cache.stored]));
      return { ...cache, locks: projectGraph(graph, cache.roots, cache.locks, !!change.index).pins };
    }
    if (!replace && !selected.has(name)) selected.set(name, cached?.ref);
    if (selected.size > packageLimit)
      return yield* Effect.fail(new PackageFailure(`Package limit: ${packageLimit} packages.`, 'Omit'));
    if (cached && !replace) {
      const pins = yield* Effect.try({
        try: () => checkPlan(installed, { roots: selected, locks }, !!change.index),
        catch: failure,
      });
      return { stored: change.stored, temporary: change.temporary, roots: selected, locks: pins };
    }
    const transport = yield* Transport;
    const { additions, downloads } = yield* Effect.tryPromise({
      try: (signal) => resolvePackages(change, transport, signal),
      catch: failure,
    });
    const cache = new Map([...change.temporary, ...change.stored]);
    const pins = yield* Effect.try({
      try: () =>
        checkPlan(install<unknown>(cache, name, additions, replace, roots, locks), {
          roots: selected,
          locks,
        }),
      catch: failure,
    });

    const downloaded: InstalledGraph = new Map();
    for (const { pkg, root, read } of downloads) {
      let count = 0;
      progress(`${pkg.name} · 0 / ${pkg.files.length} files`);
      const files = yield* Effect.forEach(
        pkg.files,
        (file) =>
          Effect.tryPromise({
            try: async (signal) => {
              const data = await read(file, signal);
              progress(`${pkg.name} · ${++count} / ${pkg.files.length} files`);
              return { path: file.path.slice(root.length), data };
            },
            catch: (error) => packageFailure(pkg.name, error),
          }),
        { concurrency: 4 },
      );
      downloaded.set(pkg.name, { ...pkg, files });
    }
    progress('');
    const plan = { roots: selected, locks: pins };
    return yield* Effect.tryPromise({
      try: (signal) => commit(db, change, plan, signal, downloaded),
      catch: failure,
    });
  });
}
