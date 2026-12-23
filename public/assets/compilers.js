// A package is either complete, or not installed. Use a digest in the cache
// key so a rebuild of the same compiler version cannot mix incompatible files.
export const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';
const base = new URL('../compilers/', import.meta.url);
const cacheName = 'nimplay-compilers-v1';
const revisionKey = cacheName + ':catalog';

async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

// Reserve a slot before loading the package: queued runs should not hold a
// second copy of the compiler in memory. All panes share this FIFO, including
// individual runs. Check mobile and pointer hints too: some browsers don't
// expose the coarse deviceMemory estimate.
const serial = navigator.deviceMemory <= 4 || navigator.userAgentData?.mobile ||
  matchMedia('(pointer: coarse)').matches;
let available = serial ? 1 : 2;
const waiting = [];

function acquireSlot(signal) {
  if (available) {
    available--;
    return;
  }
  return new Promise((resolve, reject) => {
    const resume = () => {
      signal.onabort = null;
      resolve();
    };
    signal.onabort = () => {
      waiting.splice(waiting.indexOf(resume), 1);
      reject(signal.reason);
    };
    waiting.push(resume);
  });
}

function releaseSlot() {
  if (waiting.length) waiting.shift()();
  else available++;
}

export async function catalog(update) {
  // Snapshot before fetching: a slow response must not supersede a catalog
  // another tab activated while this request was in flight.
  let previous;
  try { previous = localStorage.getItem(revisionKey); } catch { /* storage disabled */ }
  const res = await fetch(new URL('index.json', base), { cache: 'no-cache' });
  if (!res.ok) throw Error('Compiler catalog unavailable. Build a compiler before serving NimPlay.');
  const entries = await res.json();
  const store = new Installations(entries, update);
  try {
    // Without cross-tab locking, keep downloads private to this tab.
    if (navigator.locks && previous !== undefined) {
      store.revision = await sha256(new TextEncoder().encode(JSON.stringify(entries)));
      store.cache = await caches.open(cacheName);
      await store.lock(() => {
        if (previous !== store.revision && localStorage.getItem(revisionKey) === previous) {
          localStorage.setItem(revisionKey, store.revision);
        }
        return store.reconcile();
      });
    }
  } catch {
    // Private windows and non-HTTPS development hosts can lack Cache Storage.
    store.cache = null;
    for (const part of store.bundles.values()) part.cached = false;
  }
  return store.items;
}

class Installations {
  constructor(entries, update) {
    this.bundles = new Map();
    this.items = entries.map(entry => new Compiler(entry, update, this));
  }

  lock(action, signal) {
    return this.cache ? navigator.locks.request(cacheName, { signal }, action) : action();
  }

  // Called under the origin-wide lock. A tab's view of installed compilers
  // can be stale. Retain exactly the files used by complete installations.
  async reconcile(removed) {
    // Only the active catalog may prune or commit. Detach older tabs before
    // listing keys: even URLs they recognize can belong to a newer install.
    if (this.cache && localStorage.getItem(revisionKey) !== this.revision) this.cache = null;
    const keys = new Set(this.cache ? (await this.cache.keys()).map(req => req.url) : []);
    const keep = new Set(), local = new Set();
    for (const part of this.bundles.values()) part.cached = part.files.every(f => keys.has(f.url));
    for (const item of this.items) {
      if (item === removed) continue;
      if (item.memory) for (const part of item.parts) local.add(part);
      if (item.parts.every(p => p.cached)) for (const part of item.parts) keep.add(part);
    }
    for (const part of this.bundles.values()) {
      if (!local.has(part)) part.memory = null;
      part.cached = keep.has(part);
      if (part.cached) for (const file of part.files) keys.delete(file.url);
    }
    await Promise.all([...keys].map(url => this.cache.delete(url)));
  }

  // Fetch outside the lock. Commit the frontend and SDK together so another
  // tab never prunes half an install. If it removed a prerequisite during
  // download, let the caller fetch just that missing part and retry.
  async commit(parts, data, signal) {
    await this.reconcile();
    signal.throwIfAborted();
    const missing = new Map();
    for (const [i, part] of parts.entries()) {
      if (part.cached) continue;
      const bytes = part.memory || data[i];
      if (!bytes) return false;
      missing.set(part, bytes);
    }
    if (this.cache) {
      const written = [];
      try {
        for (const [part, bytes] of missing) {
          for (const [i, file] of part.files.entries()) {
            await this.cache.put(file.url, new Response(bytes[i]));
            written.push(file.url);
            signal.throwIfAborted();
          }
        }
        for (const part of missing.keys()) part.cached = true;
        return true;
      } catch {
        await Promise.all(written.map(url => this.cache.delete(url)));
        signal.throwIfAborted();
      }
    }
    // Keep a complete in-memory installation on quota failure, even if a
    // different (persisted) version currently provides the SDK.
    const local = await Promise.all(parts.map(p => missing.get(p) || p.read(this.cache)));
    signal.throwIfAborted();
    for (const [i, part] of parts.entries()) part.memory = local[i];
    return true;
  }
}

// Nim versions have different frontends but share one WASI SDK. Account for
// it once, even when two versions start downloading it at the same time.
export function sizeOf(items, missing = false) {
  const parts = new Set(items.flatMap(c => c.parts));
  let size = 0;
  for (const part of parts) if (!missing || !part.installed) size += part.size;
  return size;
}

class Bundle {
  constructor(folder, files, update) {
    this.files = files.map(([name, meta]) => ({
      name, ...meta, url: new URL(`${folder}/${name}?v=${meta.sha256}`, base).href,
    }));
    this.size = this.files.reduce((sum, f) => sum + f.size, 0);
    this.consumers = new Set();
    this.update = update;
  }

  get installed() { return this.cached || !!this.memory; }

  // Only live downloads have tab-local consumers. Persistent ownership is
  // determined by the complete installations in Cache Storage, not this set.
  prepare(item) {
    if (this.installed) return;
    this.consumers.add(item);
    if (!this.pending) {
      this.bytes = 0;
      const request = this.request = new AbortController();
      this.pending = Promise.all(this.files.map(f => this.download(f, request.signal)))
        .finally(() => request.abort());
    }
    return this.pending;
  }

  release(item) {
    if (this.consumers.delete(item) && !this.consumers.size) {
      this.request.abort();
      this.pending = this.request = null;
    }
  }

  async download(file, signal) {
    const response = await fetch(file.url, { signal, cache: 'no-store' });
    if (!response.ok) throw Error(`${file.name}: HTTP ${response.status}`);
    const reader = response.body.getReader();
    const buffer = new Uint8Array(file.size);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer.set(value, offset);
      offset += value.byteLength;
      this.bytes += value.byteLength;
      this.update();
    }
    if (offset !== file.size) throw Error(`Incomplete download: ${file.name}`);
    if (crypto.subtle && await sha256(buffer) !== file.sha256) {
      throw Error(`Checksum mismatch: ${file.name}`);
    }
    return buffer.buffer;
  }

  async read(cache) {
    const responses = await Promise.all(this.files.map(f => cache.match(f.url)));
    if (responses.every(Boolean)) return Promise.all(responses.map(r => r.arrayBuffer()));
    throw Error('Cached files were evicted. Download this compiler again.');
  }
}

class Compiler {
  constructor({ id, engine, version, files }, update, store) {
    this.store = store;
    const { bundles } = store;
    this.id = id;
    this.engine = engine;
    this.name = `${engine} ${version}`;
    const groups = new Map();
    for (const [name, meta] of Object.entries(files)) {
      const folder = meta.folder || id;
      if (!groups.has(folder)) groups.set(folder, []);
      groups.get(folder).push([name, meta]);
    }
    this.parts = [];
    for (const [folder, group] of groups) {
      if (!bundles.has(folder)) bundles.set(folder, new Bundle(folder, group, update));
      this.parts.push(bundles.get(folder));
    }
    this.update = update;
    this.stage = '';
    this.error = '';
  }

  get installed() { return this.memory || this.parts.every(part => part.cached); }
  get memory() { return this.parts.every(part => part.memory); }
  get size() { return this.downloadSize || sizeOf([this], !this.installed); }
  get bytes() { return this.downloading?.reduce((sum, part) => sum + part.bytes, 0); }

  get status() {
    if (this.stage === 'Downloading') {
      return `${Math.floor(this.bytes * 100 / this.size)}% · ${mb(this.bytes)} / ${mb(this.size)}`;
    }
    if (this.stage === 'Queued') return this.stage;
    if (this.stage) return this.stage + '…';
    if (this.installed) return this.memory ? 'This tab only' : 'Downloaded';
    return 'Not downloaded';
  }

  async remove() {
    await this.store.lock(() => this.store.reconcile(this));
    this.error = '';
    this.update();
  }

  async install(signal) {
    // Another tab may have installed the SDK or the entire compiler since
    // this page opened. Check before starting any network requests.
    if (this.store.cache) {
      this.stage = 'Checking cache';
      this.update();
      await this.store.lock(() => this.store.reconcile(), signal);
      signal.throwIfAborted();
      if (this.installed) return;
    }
    this.stage = 'Downloading';
    const cancelled = new Promise((_, reject) => { signal.onabort = () => reject(signal.reason); });
    try {
      do {
        this.downloadSize = sizeOf([this], true);
        this.downloading = this.parts.filter(p => !p.installed);
        this.update();
        const downloads = Promise.all(this.parts.map(part => part.prepare(this)));
        const data = await Promise.race([downloads, cancelled]);
        if (await this.store.lock(() => this.store.commit(this.parts, data, signal), signal)) return;
      } while (!signal.aborted);
    } finally {
      for (const part of this.parts) part.release(this);
      signal.onabort = this.downloading = this.downloadSize = null;
    }
  }

  async load() {
    if (this.memory) return this.parts.flatMap(p => p.memory);
    try {
      return (await Promise.all(this.parts.map(p => p.read(this.store.cache)))).flat();
    } catch (error) {
      // Eviction invalidates the entire installation, including its claim on
      // shared files. Reconcile all versions in case the SDK itself is gone.
      await this.store.reconcile();
      throw error;
    }
  }

  // No source means install only. A new worker for each execution also resets
  // compiler globals, WASM memory, and the filesystem between programs.
  async start(source) {
    if (this.stage) return;
    const request = this.request = new AbortController();
    const { signal } = request;
    this.error = '';
    let worker, timer, reserved = false;
    try {
      if (source !== undefined) {
        this.stage = 'Queued';
        this.update();
        await acquireSlot(signal);
        reserved = true;
        signal.throwIfAborted();
      }
      if (!this.installed) await this.install(signal);
      signal.throwIfAborted();
      if (source === undefined) return;
      this.stage = 'Loading';
      this.update();
      const data = await this.store.lock(() => this.load(), signal);
      signal.throwIfAborted();
      this.stage = 'Starting';
      this.update();
      worker = new Worker(new URL('./worker.js', import.meta.url));
      const files = Object.fromEntries(this.parts.flatMap(p => p.files).map((file, i) => [file.name, data[i]]));
      return await new Promise((resolve, reject) => {
        signal.onabort = () => resolve();
        timer = setTimeout(() => reject(Error('Execution timed out after 30 seconds.')), 30000);
        worker.onerror = event => reject(Error(event.message || 'Compiler worker stopped.'));
        worker.onmessage = ({ data }) => {
          if (!data.stage) return resolve(data);
          this.stage = data.stage;
          this.update();
        };
        worker.postMessage({ engine: this.engine, files, source }, this.memory ? [] : data);
      });
    } catch (error) {
      if (!signal.aborted) this.error = error.message || 'Download failed.';
    } finally {
      clearTimeout(timer);
      request.abort();
      this.request = null;
      worker?.terminate();
      if (reserved) releaseSlot();
      this.stage = '';
      this.update();
    }
  }
}
