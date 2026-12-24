import * as Schema from 'effect/Schema';
import { PackageFailure, type InstalledGraph } from '../domain/packages.ts';
import { packageNamePattern } from '../domain/selection.ts';

export interface PackageStorage {
  initial: InstalledGraph;
  commit: (
    mutate: (graph: InstalledGraph) => InstalledGraph,
    signal: AbortSignal,
  ) => Promise<InstalledGraph | null>;
}

const packageName = Schema.String.pipe(Schema.pattern(packageNamePattern));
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

// Check metadata and Blob handles, never copy or decode file bodies.
function readGraph(value: unknown): InstalledGraph {
  if (value === undefined) return new Map();
  if (!(value instanceof Map) || [...value].some(([name, pkg]) => !entry(pkg) || pkg.name !== name)) {
    throw new PackageFailure('Invalid stored package graph.');
  }
  return value as InstalledGraph;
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
          next = mutate(readGraph(read.result));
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
    const initial = readGraph(
      await result(db.transaction('sources').objectStore('sources').get('installed')),
    );
    const connection = db;
    return {
      initial,
      commit: (mutate, signal) => commit(connection, mutate, signal),
      close: () => connection.close(),
    };
  } catch {
    db?.close();
    return { initial: new Map(), commit: () => Promise.resolve(null), close: () => {} };
  }
}
