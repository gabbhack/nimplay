import { sha256 } from '../domain/digest.ts';
import { readCatalog } from './catalog.ts';
import { observeOfflineWabt, requestOfflineWabt } from './offline.ts';
import { Component, Installations, type Installation, type Update } from './installations.ts';

export { Component, Installation, downloadSize, sizeOf, type Update } from './installations.ts';

declare const __NIMPLAY_ARTIFACT_BASE__: string;
declare const __NIMPLAY_WABT__: { size: number; sha256: string };

// A digest in each cache key keeps rebuilds separate. Inventory reports
// completeness; only loading and checking the bytes verifies an installation.
const base = new URL('compilers/', document.baseURI);
const artifacts = __NIMPLAY_ARTIFACT_BASE__;
const localWabt = new URL('wabt/wabt.js', base).href;
const remoteWabt = artifacts ? artifacts + __NIMPLAY_WABT__.sha256 + '/wabt.js' : undefined;
const cacheName = 'nimplay-compilers-v1';
const channel = base.pathname === '/compilers/' ? cacheName : cacheName + ':' + base.pathname;
const revisionKey = channel + ':catalog';

export let cacheChanges: BroadcastChannel | undefined;
try {
  cacheChanges = new BroadcastChannel(channel);
} catch {
  /* Optional cross-tab updates. */
}

export async function catalog(update: Update, signal?: AbortSignal) {
  // Snapshot before fetching: a slow response must not supersede a catalog
  // another tab activated while this request was in flight.
  let previous: string | null | undefined;
  try {
    previous = localStorage.getItem(revisionKey);
  } catch {
    /* storage disabled */
  }
  const res = await fetch(new URL('index.json', base), { cache: 'no-cache' });
  if (!res.ok) throw Error('Compiler catalog unavailable. Build a compiler before serving NimPlay.');
  // The decoder may reorder keys. Older tabs hash the original JSON order.
  const entries: unknown = await res.json();
  const wabt = new Component('wabt.js', localWabt, __NIMPLAY_WABT__, update, remoteWabt);
  if (signal) observeOfflineWabt(wabt, remoteWabt ?? localWabt, signal);
  const store = new Installations(readCatalog(entries), update, {
    base,
    cacheName,
    editor: { revisionKey, cacheChanges, artifacts, wabt },
  });
  try {
    // Without cross-tab locking, keep downloads private to this tab.
    if ('locks' in navigator && previous !== undefined) {
      store.revision = await sha256(new TextEncoder().encode(JSON.stringify(entries)));
      store.cache = await caches.open(cacheName);
      await store.lock(() => {
        if (previous !== store.revision && localStorage.getItem(revisionKey) === previous) {
          localStorage.setItem(revisionKey, store.revision);
        }
        return store.refresh(true);
      });
    }
  } catch {
    // Private windows and non-HTTPS development hosts can lack Cache Storage.
    store.cache = null;
    for (const file of store.files.values()) file.cached = false;
  }
  return store.items;
}

export async function refreshCache(items: Installation[], change?: { revision: string; removed?: string }) {
  const store = items[0]?.store;
  if (!change) requestOfflineWabt();
  if (!store?.cache) return;
  await store.lock(async () => {
    if (!(await store.refresh())) return;
    // Missing keys alone may be eviction, not an explicit Remove.
    if (change?.removed && change.revision === store.revision) {
      const item = store.inventory.find((c) => c.cacheId === change.removed);
      if (item && !item.cached) item.clearRetries();
    }
    // Another tab may have repaired a component under the same cache key.
    // Check only outstanding retries, not every file in every installation.
    for (const file of store.files.values()) {
      if (!file.cached || !file.retries.size) continue;
      if (await file.readCached(store.cache)) file.retries.clear();
      else store.invalidate(file);
    }
  });
}
