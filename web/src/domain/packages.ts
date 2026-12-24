import { packageLimit, packageNamePattern } from './selection.ts';

export interface PackageEntry {
  name: string;
  repo?: string | undefined;
  prefix?: string;
  external?: boolean | undefined;
  description?: string;
  search?: string;
}
export interface PackageFile {
  path: string;
  data: Blob;
}
export interface PackageNode<File = PackageFile> extends PackageEntry {
  dependencies: string[];
  files: File[];
  size: number;
  direct?: boolean;
  sha?: string | undefined;
  ref?: string | undefined;
  skipped?: string[];
}
export type InstalledGraph<File = PackageFile> = Map<string, PackageNode<File>>;
export type Registry = Map<string, PackageEntry>;
export type Roots = Map<string, string | undefined>;
export type Pins = Map<string, string>;

export class PackageFailure extends Error {
  readonly _tag = 'PackageFailure';
  readonly action: 'Retry' | 'RetryRemoval' | 'Replace' | 'Omit' | 'Notice';
  latest?: InstalledGraph;
  constructor(message: string, action: PackageFailure['action'] = 'Notice') {
    super(message);
    this.action = action;
  }
}

export const packageKey = (name: string) => name.toLowerCase().replace(/_/g, '');
export const validPath = (path: string) => /^\w[\w.+-]*(?:\/\w[\w.+-]*)*$/.test(path);

export interface RegistryRecord {
  name: string;
  url?: string | undefined;
  alias?: string | undefined;
  method?: string | undefined;
  subdir?: string | undefined;
  description?: string | undefined;
  tags?: readonly string[] | undefined;
}

function repository({ url, method, subdir }: RegistryRecord) {
  if (typeof url !== 'string') return;
  const match = url.match(/^https:\/\/(?:www\.)?github\.com\/([\w-]+\/[\w.-]+)\/?(?:\?subdir=([\w./-]+))?$/i);
  if (!match?.[1] || method !== 'git') return;
  const repo = match[1].replace(/\.git$/i, '');
  const dir = subdir || match[2] || '';
  if (!validPath(repo) || (dir && !validPath(dir))) return;
  return { repo, prefix: dir ? dir + '/' : '' };
}

export function registryIndex(list: readonly RegistryRecord[]): Registry {
  const entries: Registry = new Map(),
    aliases = new Map<string, string[]>();
  for (const item of list) {
    if (!packageNamePattern.test(item.name)) continue;
    if (typeof item.alias === 'string') {
      const key = packageKey(item.alias);
      const names = aliases.get(key) ?? [];
      names.push(item.name);
      aliases.set(key, names);
    } else {
      const { name, description = '', tags = [] } = item;
      const search = [name, description, tags].join(' ').toLowerCase();
      entries.set(packageKey(name), { name, description, search, ...repository(item) });
    }
  }
  // Map iteration visits newly resolved names too. Cycles without a real
  // package never enter the index.
  for (const [key, target] of entries) {
    for (const name of aliases.get(key) ?? []) {
      const alias = packageKey(name);
      const existing = entries.get(alias);
      if (existing && existing !== target) continue;
      target.search = (target.search ?? '') + ' ' + name.toLowerCase();
      entries.set(alias, target);
    }
  }
  if (!entries.size) throw Error('Empty package registry.');
  return entries;
}

const fileLimit = 4096,
  byteLimit = 64 * 1024 * 1024;

export function checkLimits(graph: InstalledGraph<unknown>) {
  let files = 0,
    bytes = 0;
  for (const pkg of graph.values()) {
    files += pkg.files.length;
    bytes += pkg.size;
  }
  if (graph.size > packageLimit)
    throw new PackageFailure(
      `Package limit: ${graph.size} packages requested, maximum ${packageLimit}.`,
      'Omit',
    );
  if (files > fileLimit)
    throw new PackageFailure(`Package file limit: ${files} files requested, maximum ${fileLimit}.`, 'Omit');
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw Error('Invalid package size.');
  if (bytes > byteLimit)
    throw new PackageFailure(
      `Package size limit: ${(bytes / 1048576).toFixed(2)} MiB requested, maximum ${byteLimit / 1048576} MiB.`,
      'Omit',
    );
}

export const legacyCache =
  'Some cached packages need an older release. To remove them, use that release and reload.';

// Limits and ownership use the full cache. Projects can only use complete, portable closures.
export function compatiblePackages<F>(graph: InstalledGraph<F>) {
  const available = new Map(graph);
  let count;
  do {
    count = available.size;
    for (const [name, pkg] of available) {
      if (!packageNamePattern.test(name) || pkg.dependencies.some((child) => !available.has(child)))
        available.delete(name);
    }
  } while (available.size !== count);
  return available;
}

export function matchesRef(pkg: PackageNode<unknown> | undefined, ref: string | undefined) {
  return !ref || pkg?.ref === ref || pkg?.sha === ref || pkg?.sha?.startsWith(`tag-${ref}:`);
}

// Prefer the installed spelling, then a saved pin, even if a different parent installs first.
export function externalIndex(installed: InstalledGraph, roots: Roots, locks: Pins) {
  const entries: Registry = new Map();
  for (const name of [...roots.keys(), ...locks.keys()]) entries.set(packageKey(name), { name });
  for (const pkg of installed.values()) if (pkg.external) entries.set(packageKey(pkg.name), pkg);
  return entries;
}

// Only bare, literal HTTPS GitHub repositories can supplement the registry.
// A direct URL is never allowed to redirect a registered package name.
export function dependency(index: Registry, request: string, external: Registry) {
  const repo = request.startsWith('https://')
    ? request.slice('https://github.com/'.length).replace(/\.git$/, '')
    : null;
  const name = repo ? repo.split('/')[1] : request;
  if (!name) throw Error(`Invalid dependency: ${request}`);
  const target = index.get(packageKey(name));
  if (!repo) {
    if (!target) throw Error(`Dependency not found in nim-lang/packages: ${name}`);
    return target;
  }
  if (!validPath(repo) || !packageNamePattern.test(name))
    throw Error(`Invalid GitHub dependency: ${request}`);
  if (target) {
    if (target.repo?.toLowerCase() !== repo.toLowerCase() || target.prefix) {
      throw Error(`GitHub dependency conflicts with registered package: ${name}`);
    }
    return target;
  }
  const previous = external.get(packageKey(name));
  if (previous?.repo) {
    if (previous.repo.toLowerCase() !== repo.toLowerCase())
      throw Error(`Conflicting GitHub dependencies: ${name}`);
    return previous;
  }
  const entry = { name: previous?.name ?? name, repo, external: true };
  external.set(packageKey(name), entry);
  return entry;
}

// Resolve aliases only after an explicit registry request. Persist the registry
// spelling so an offline reload can find the cached graph without the index.
export function canonicalSelection(
  index: Registry,
  roots: Roots,
  locks: Pins,
  installed: InstalledGraph = new Map(),
) {
  const labels = new Map<string, string>();
  const external = externalIndex(installed, roots, locks);
  function normalize<T>(values: Map<string, T>, kind: string) {
    const result = new Map<string, T>();
    for (const [name, value] of values) {
      const key = packageKey(name);
      const canonical = index.get(key)?.name ?? external.get(key)?.name ?? name;
      if (result.has(canonical) && result.get(canonical) !== value) {
        throw new PackageFailure(
          `Conflicting package ${kind} for ${canonical}. Omit a conflicting request.`,
          'Omit',
        );
      }
      result.set(canonical, value);
      if (kind === 'versions' && name !== canonical) labels.set(canonical, name);
    }
    return result;
  }
  const names = normalize(roots, 'versions'),
    pins = normalize(locks, 'revisions');
  for (const [name, ref] of names) {
    const pin = pins.get(name);
    if (ref && (pin?.startsWith('cdn-') || (pin?.startsWith('tag-') && !pin.startsWith(`tag-${ref}:`)))) {
      throw new PackageFailure(`Conflicting package version and CDN pin for ${name}.`, 'Omit');
    }
  }
  return { roots: names, locks: pins, labels };
}

export function mismatch(pkg: PackageNode<unknown>, roots: Roots, locks: Pins) {
  return locks.has(pkg.name) ? locks.get(pkg.name) !== pkg.sha : !matchesRef(pkg, roots.get(pkg.name));
}

// Unresolved manifests may still refer to any of the original pins. Prune
// them only when we know the full closure, including all its aliases.
export function projectGraph<F>(
  graph: InstalledGraph<F>,
  roots: Roots,
  locks: Pins,
  registryLoaded: boolean,
) {
  const active = [];
  const needed = new Set(roots.keys());
  let complete = true;
  for (const name of needed) {
    const pkg = graph.get(name);
    if (pkg) active.push(pkg);
    if (!pkg || mismatch(pkg, roots, locks)) {
      complete = false;
      continue;
    }
    for (const child of pkg.dependencies) needed.add(child);
  }
  const pendingPins = !registryLoaded && roots.size && [...locks.keys()].some((name) => !needed.has(name));
  const pins = new Map(complete && !pendingPins ? [] : locks);
  const overLimit = new Set([...pins.keys(), ...active.map((pkg) => pkg.name)]).size > packageLimit;
  // A pin outside the known graph may alias even a cached root. Do not invent a second pin for it.
  const unknownRef =
    !registryLoaded &&
    ([...roots].some(([name, ref]) => ref && !graph.has(name)) ||
      [...locks.keys()].some((name) => !graph.has(name)));
  const mounted = overLimit
    ? []
    : active.filter(
        (pkg) =>
          !mismatch(pkg, roots, locks) &&
          (locks.has(pkg.name) || (!pendingPins && (!unknownRef || roots.has(pkg.name)))),
      );
  for (const pkg of mounted) if (pkg.sha) pins.set(pkg.name, pkg.sha);
  return { active, pins, mounted, overLimit };
}

// Resolve ownership against the graph at commit time. A concurrent download
// may have installed a different tree (and therefore different dependencies).
export function install<F>(
  installed: InstalledGraph<F>,
  name: string,
  additions: InstalledGraph<F>,
  replace: boolean,
  roots: Roots,
  locks: Pins,
) {
  const next = new Map(installed);
  const needed = new Set([name]);
  for (const key of needed) {
    if (!packageNamePattern.test(key)) throw new PackageFailure(legacyCache);
    const existing = installed.get(key);
    const pkg = replace && key === name ? additions.get(key) : existing || additions.get(key);
    if (!pkg) throw new PackageFailure(`${key} was removed in another tab. Retry the download.`, 'Retry');
    const requested = additions.get(key);
    if (
      !existing &&
      pkg.external &&
      [...installed.keys()].some((name) => packageKey(name) === packageKey(key))
    ) {
      throw new PackageFailure(`${key} was installed in another tab. Retry the download.`, 'Retry');
    }
    if (
      requested &&
      (requested.external || pkg.external) &&
      requested.repo?.toLowerCase() !== pkg.repo?.toLowerCase()
    ) {
      throw new PackageFailure(`${key} changed repositories in another tab. Retry the download.`, 'Retry');
    }
    const ref = roots.get(key);
    if (ref && !locks.has(key) && !matchesRef(pkg, ref))
      throw new PackageFailure(`Replace ${key} with ${ref} first.`, 'Replace');
    next.set(key, { ...pkg, direct: (key === name && (!replace || roots.has(key))) || !!existing?.direct });
    for (const dep of pkg.dependencies) needed.add(dep);
  }
  // The new revision may no longer require some of the old dependencies.
  return replace ? remove(next, null, roots) : next;
}

export function remove<F>(installed: InstalledGraph<F>, name: string | null, roots: Roots) {
  const next: InstalledGraph<F> = new Map();
  function keep(pkg: PackageNode<F>) {
    if (next.has(pkg.name)) return;
    next.set(pkg.name, pkg);
    for (const child of pkg.dependencies) {
      const dependency = installed.get(child);
      if (!dependency)
        throw new PackageFailure(`${child} was removed in another tab. Retry the download.`, 'Retry');
      keep(dependency);
    }
  }
  for (const pkg of installed.values()) {
    if (pkg.name !== name && pkg.direct) keep(pkg);
  }
  // A shared project may select a dependency that just lost its last owner.
  // Persist these roots so another tab cannot collect them. Determine the full
  // set before visiting their dependencies: selected roots can depend on each other.
  const retained = [...roots.keys()].filter((key) => key !== name && !next.has(key));
  for (const key of retained) {
    const pkg = installed.get(key);
    if (!pkg) continue;
    keep(pkg);
    next.set(key, { ...pkg, direct: true });
  }
  const remaining = name && next.get(name);
  if (remaining) next.set(remaining.name, { ...remaining, direct: false });
  return next;
}
