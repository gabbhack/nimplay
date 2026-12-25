import {
  denseArray,
  record,
  integer,
  optionalBoolean,
  optionalString,
  packageFile,
} from '../workers/requests.ts';
import {
  compatiblePackages,
  PackageFailure,
  type InstalledGraph,
  type PackageNode,
} from '../domain/packages.ts';
import { resourcePath } from '../domain/package-resources.ts';
import { packageLimit, packageRef, validPin } from '../domain/selection.ts';

export interface PackageStorage {
  initial: InstalledGraph;
  warning?: string;
  commit: (
    mutate: (graph: InstalledGraph) => InstalledGraph,
    signal: AbortSignal,
  ) => Promise<InstalledGraph | null>;
}

// Older registries allowed names longer than the current project and pin format.
const packageName = (name: unknown) => typeof name === 'string' && /^\w[\w.-]*$/.test(name);

const invalidCache =
  'Invalid or incomplete package cache. Changes are blocked. Restore the cache and reload.';

// Check metadata and Blob handles, never copy or decode file bodies.
function validEntry(value: unknown): value is PackageNode {
  return (
    record(value) &&
    packageName(value.name) &&
    denseArray(value.files) &&
    value.files.every((file) => packageFile(file) && resourcePath(file.path)) &&
    integer(value.size) &&
    value.size >= 0 &&
    denseArray(value.dependencies) &&
    value.dependencies.every(packageName) &&
    optionalString(value.repo) &&
    optionalBoolean(value.direct) &&
    optionalBoolean(value.external) &&
    (value.skipped === undefined ||
      (denseArray(value.skipped) && value.skipped.every((item) => typeof item === 'string'))) &&
    (value.sha === undefined || !!validPin(value.sha)) &&
    (value.ref === undefined ||
      (typeof value.ref === 'string' && value.ref.length <= 128 && packageRef.test(value.ref)))
  );
}

function readGraph(value: unknown = new Map()) {
  const initial: InstalledGraph = new Map();
  if (!(value instanceof Map) || value.size > packageLimit) return { initial, invalid: true };
  let invalid = false;
  for (const [name, pkg] of value) {
    if (!validEntry(pkg) || pkg.name !== name) {
      invalid = true;
      continue;
    }
    if (pkg.dependencies.some((child) => !value.has(child))) invalid = true;
    initial.set(pkg.name, pkg);
  }
  return { initial: invalid ? compatiblePackages(initial) : initial, invalid };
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
        try {
          const { initial, invalid } = readGraph(read.result);
          if (invalid) throw new PackageFailure(invalidCache);
          next = mutate(initial);
        } catch (error) {
          reject(error instanceof Error ? error : Error(String(error)));
          return;
        }
        try {
          store.put(next, 'installed');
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
    const { initial, invalid } = readGraph(
      await result(db.transaction('sources').objectStore('sources').get('installed')),
    );
    const connection = db;
    return {
      initial,
      warning: invalid ? invalidCache : '',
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
