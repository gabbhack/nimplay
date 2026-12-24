import * as Schema from 'effect/Schema';
import { checkLimits, PackageFailure, type InstalledGraph, type PackageNode } from '../domain/packages.ts';
import { resourcePath } from '../domain/package-resources.ts';
import { packageLimit, packageNamePattern, packageRef, validPin } from '../domain/selection.ts';

export interface PackageStorage {
  initial: InstalledGraph;
  warning?: string;
  commit: (
    mutate: (graph: InstalledGraph) => InstalledGraph,
    signal: AbortSignal,
  ) => Promise<InstalledGraph | null>;
}

// Older registries allowed names longer than the current project and pin format.
const packageName = Schema.String.pipe(Schema.pattern(/^\w[\w.-]*$/));
const entry = Schema.is(
  Schema.Struct({
    name: packageName,
    files: Schema.Array(Schema.Struct({ path: Schema.String, data: Schema.instanceOf(Blob) })),
    size: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
    dependencies: Schema.Array(packageName),
    repo: Schema.optional(Schema.String),
    ref: Schema.optional(Schema.String),
    sha: Schema.optional(Schema.String),
    direct: Schema.optional(Schema.Boolean),
    external: Schema.optional(Schema.Boolean),
    skipped: Schema.optional(Schema.Array(Schema.String)),
  }),
);

const invalidCache =
  'Invalid or incomplete package cache. Changes are blocked. Restore the cache and reload.';
const legacyCache =
  'Some cached packages need an older release. To remove them, use that release and reload.';

// Check metadata and Blob handles, never copy or decode file bodies.
function validEntry(value: unknown): value is PackageNode {
  return (
    entry(value) &&
    value.files.every((file) => resourcePath(file.path)) &&
    (value.sha === undefined || !!validPin(value.sha)) &&
    (value.ref === undefined || (value.ref.length <= 128 && packageRef.test(value.ref)))
  );
}

function readGraph(value: unknown = new Map()) {
  const initial: InstalledGraph = new Map();
  const hidden: InstalledGraph = new Map();
  if (!(value instanceof Map) || value.size > packageLimit) return { initial, hidden, invalid: true };
  let invalid = false;
  for (const [name, pkg] of value) {
    if (!validEntry(pkg) || pkg.name !== name) {
      invalid = true;
      continue;
    }
    if (pkg.dependencies.some((child) => !value.has(child))) invalid = true;
    const target = packageNamePattern.test(pkg.name) ? initial : hidden;
    target.set(pkg.name, pkg);
  }
  // An unusable dependency also excludes every parent, regardless of record order.
  let count;
  do {
    count = initial.size;
    for (const [name, pkg] of initial) {
      if (pkg.dependencies.every((child) => initial.has(child))) continue;
      hidden.set(name, pkg);
      initial.delete(name);
    }
  } while (initial.size !== count);
  return { initial, hidden, invalid };
}

function preserveLegacy(initial: InstalledGraph, hidden: InstalledGraph, next: InstalledGraph) {
  if (!hidden.size) return next;
  // Removal and replacement may have collected dependencies still needed by an older release.
  const needed = new Set(hidden.keys());
  for (const name of needed) {
    const pkg = hidden.get(name) ?? initial.get(name);
    if (!pkg || next.has(name)) throw new PackageFailure(legacyCache);
    if (initial.has(name)) next.set(name, { ...pkg, direct: false });
    for (const child of pkg.dependencies) if (!next.has(child)) needed.add(child);
  }
  const persisted = new Map([...next, ...hidden]);
  checkLimits(persisted);
  return persisted;
}

function result<A>(request: IDBRequest<A>) {
  return new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? Error('Storage request failed.'));
  });
}

// Read, recheck and write in the same transaction. Only storage failures
// permit a memory fallback. A graph conflict must reach the caller.
function commit(db: IDBDatabase, mutate: (graph: InstalledGraph) => InstalledGraph, signal: AbortSignal) {
  return new Promise<InstalledGraph | null>((resolve, reject) => {
    signal.throwIfAborted();
    let next: InstalledGraph;
    try {
      const tx = db.transaction('sources', 'readwrite');
      signal.onabort = () => {
        try {
          tx.abort();
        } catch {
          // IndexedDB has already started committing.
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => resolve(null);
      const store = tx.objectStore('sources');
      const read = store.get('installed');
      read.onsuccess = () => {
        let persisted: InstalledGraph;
        try {
          const { initial, hidden, invalid } = readGraph(read.result);
          if (invalid) throw new PackageFailure(invalidCache);
          next = mutate(initial);
          persisted = preserveLegacy(initial, hidden, next);
        } catch (error) {
          reject(error instanceof Error ? error : Error(String(error)));
          return;
        }
        try {
          store.put(persisted, 'installed');
        } catch {
          tx.abort();
        }
      };
    } catch {
      resolve(null);
    }
  }).finally(() => {
    signal.onabort = null;
    signal.throwIfAborted();
  });
}

export async function openPackageStorage(): Promise<PackageStorage & { close: () => void }> {
  let db: IDBDatabase | undefined;
  try {
    const request = indexedDB.open('nimplay-packages', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sources');
    db = await result(request);
    const { initial, hidden, invalid } = readGraph(
      await result(db.transaction('sources').objectStore('sources').get('installed')),
    );
    const connection = db;
    return {
      initial,
      warning: invalid ? invalidCache : hidden.size ? legacyCache : '',
      commit: (mutate, signal) => commit(connection, mutate, signal),
      close: () => connection.close(),
    };
  } catch {
    db?.close();
    return {
      initial: new Map(),
      warning: 'Storage unavailable. New downloads stay in this tab.',
      commit: () => Promise.resolve(null),
      close: () => {},
    };
  }
}
