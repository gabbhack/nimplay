import { readCatalog } from '../../web/src/infrastructure/catalog.ts';
import { parseFlags } from '../../web/src/domain/flags.ts';

// A digest in each cache key keeps rebuilds separate. Inventory reports
// completeness; only loading and checking the bytes verifies an installation.
export const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';
const base = new URL('compilers/', document.baseURI);
const cacheName = 'nimplay-compilers-v1';
const revisionKey = cacheName + ':catalog';

export let cacheChanges;
try { cacheChanges = new BroadcastChannel(cacheName); } catch { /* Optional cross-tab updates. */ }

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
const capacity = serial ? 1 : 2;
let available = capacity;
const waiting = [];

// An SMP machine occupies both slots. Preserve FIFO even if a one-slot
// job behind it could start sooner. Cancelling the head unblocks the next.
function schedule() {
  while (waiting.length && waiting[0].cost <= available) {
    const { cost, signal, resolve } = waiting.shift();
    available -= cost;
    signal.onabort = null;
    resolve();
  }
}

function acquireSlot(signal, cost) {
  return new Promise((resolve, reject) => {
    const job = { cost, signal, resolve };
    signal.onabort = () => {
      waiting.splice(waiting.indexOf(job), 1);
      reject(signal.reason);
      schedule();
    };
    waiting.push(job);
    schedule();
  });
}

export const jspi = typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function';
export const smp = globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined';

export async function catalog(update) {
  // Snapshot before fetching: a slow response must not supersede a catalog
  // another tab activated while this request was in flight.
  let previous;
  try { previous = localStorage.getItem(revisionKey); } catch { /* storage disabled */ }
  const res = await fetch(new URL('index.json', base), { cache: 'no-cache' });
  if (!res.ok) throw Error('Compiler catalog unavailable. Build a compiler before serving NimPlay.');
  const entries = readCatalog(await res.json());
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

export async function refreshCache(items, change) {
  const store = items[0]?.store;
  if (!store?.cache) return;
  await store.lock(async () => {
    if (!await store.refresh()) return;
    // Missing keys alone may be eviction, not an explicit Remove.
    if (change?.removed && change.revision === store.revision) {
      const item = store.inventory.find(c => c.cacheId === change.removed);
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

// A shared SDK component is the same object in every compiler that uses it.
// Count its bytes once, not once per pane or per entry in the manager.
export function sizeOf(items, missing = false) {
  const files = new Set(items.flatMap(c => c.files));
  let size = 0;
  for (const f of files) if (missing ? !f.cached && !f.memory : f.cached) size += f.size;
  return size;
}

export function downloadSize(panes) {
  return sizeOf(panes.map(({ compiler, format, linux }) => ({ files: compiler.filesFor(format, linux) })), true);
}

class Installations {
  constructor(entries, update) {
    this.files = new Map();
    // Standalone download rows: Linux components are shared across versions,
    // not required for a WASI installation and removable independently.
    const labels = { core: 'Linux ARM64', display: 'Linux · SDL2 / SDL3 / X11', audio: 'Linux · ALSA', smp: 'Linux · SMP' };
    const assets = entries.find(c => c.linux)?.linux;
    this.layers = {};
    if (assets) {
      for (const [layer, name] of Object.entries(labels)) {
        const files = Object.fromEntries(Object.entries(assets).filter(([, meta]) => meta.layer === layer));
        this.layers[layer] = new Compiler({ id: 'linux', engine: 'Linux', layer, name, files }, update, this);
      }
    }
    this.items = entries.map(entry => new Compiler(entry, update, this));
    this.inventory = this.items.concat(Object.values(this.layers));
  }

  lock(action, signal) {
    return this.cache ? navigator.locks.request(cacheName, { signal }, action) : action();
  }

  // Called under the origin-wide lock before reading, committing or removing.
  // Only the active catalog may prune keys. Keep current partial installations
  // so they can be verified and resumed, including after an interrupted repair.
  async refresh(prune = false) {
    if (!this.cache) return false;
    if (localStorage.getItem(revisionKey) !== this.revision) {
      this.cache = null;
      for (const file of this.files.values()) file.cached = false;
      return false;
    }
    const keys = new Set((await this.cache.keys()).map(req => req.url));
    for (const file of this.files.values()) file.cached = keys.delete(file.url);
    // If deletion leaves only SDK files, keep them removable on the last
    // frontend's row (or one Nim row on reload), not on every Nim version.
    this.sdkRow = this.items.find(c => c.engine === 'Nim' && c.hasFrontend) ||
      this.sdkRow || this.items.find(c => c.engine === 'Nim');
    for (const item of this.inventory) {
      // Restoring the SDK can fill the last gap in another compiler. Its
      // remaining files have not been checked by the restoring compiler.
      if (!item.complete) item.verified = false;
      if (!item.cached) item.removalError = '';
    }
    if (prune) await Promise.all([...keys].map(url => this.cache.delete(url)));
    return true;
  }

  invalidate(file) {
    // A run can mix a frontend with independent Linux layers, and a
    // shared WASI component can belong to more than one installation.
    for (const item of this.inventory) {
      if (item.files.includes(file)) item.verified = false;
    }
  }

  async changed(removing) {
    try { await this.refresh(); } catch { /* Keep individually confirmed changes. */ }
    const removed = removing && !removing.cached ? removing.cacheId : null;
    cacheChanges?.postMessage({ revision: this.revision, removed });
  }

  // Never delete an SDK still referenced by another frontend, including a
  // resumable one. If the inventory is unavailable, do not guess ownership.
  async remove(item) {
    const others = this.inventory.filter(c => c !== item);
    const local = new Set(others.filter(c => c.files.some(f => !f.folder && f.memory)).flatMap(c => c.files));
    for (const file of item.files) if (!local.has(file)) file.memory = null;
    if (!this.cache) return;
    try {
      if (!await this.refresh()) return;
      const keep = new Set(others.filter(c => c.hasFrontend).flatMap(c => c.files));
      await Promise.all(item.files.filter(f => f.cached && !keep.has(f)).map(async file => {
        try {
          await this.cache.delete(file.url);
          file.cached = false;
        } catch { /* Leave failed deletions visible for Retry removal. */ }
      }));
      await this.changed(item);
    } catch { /* Keep the last known inventory if storage becomes unavailable. */ }
    if (item.cached) item.removalError = 'Could not remove all cached files.';
  }
}

class Component {
  constructor(name, url, meta, update) {
    Object.assign(this, meta, { name, url, update });
    this.consumers = new Set();
    // A component may be shared by several installations. Keep one retry
    // token per owner, without retaining any pane or its historical errors.
    this.retries = new Map();
  }

  retryFor(installation) {
    if (!this.retries.has(installation)) this.retries.set(installation, { file: this });
    return this.retries.get(installation);
  }

  // Only active loads have tab-local consumers. Persistent ownership is
  // determined by the inventory under the cache lock, not this set.
  prepare(item) {
    this.consumers.add(item);
    if (!this.pending) {
      this.bytes = 0;
      const request = this.request = new AbortController();
      this.pending = this.download(request.signal).finally(() => request.abort());
    }
    return this.pending;
  }

  release(item) {
    if (this.consumers.delete(item) && !this.consumers.size) {
      this.request.abort();
      this.pending = this.request = null;
    }
  }

  async verified(buffer) {
    return buffer.byteLength === this.size && (!crypto.subtle || await sha256(buffer) === this.sha256);
  }

  // Never trust a cache key (or a previous read) for bytes that will be
  // executed. Only pass this exact checked buffer on to the worker.
  async readCached(cache) {
    try {
      const response = await cache.match(this.url);
      if (response) {
        const buffer = await response.arrayBuffer();
        if (await this.verified(buffer)) return buffer;
      }
    } catch { /* An unreadable response needs the same repair as corrupt bytes. */ }
  }

  async download(signal) {
    const response = await fetch(this.url, { signal, cache: 'no-store' });
    if (!response.ok) throw Error(`${this.name}: HTTP ${response.status}`);
    const reader = response.body.getReader();
    const buffer = new Uint8Array(this.size);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer.set(value, offset);
      offset += value.byteLength;
      this.bytes += value.byteLength;
      this.update();
    }
    if (offset !== this.size) throw Error(`Incomplete download: ${this.name}`);
    if (!await this.verified(buffer)) throw Error(`Checksum mismatch: ${this.name}`);
    return buffer.buffer;
  }
}

class Compiler {
  constructor({ id, engine, name, version, revision, formats = [], files, linux, layer }, update, store) {
    this.store = store;
    this.installation = this;
    this.id = id;
    // Linux layers share the same URL directory but are removed independently.
    this.cacheId = layer ? `${id}:${layer}` : id;
    this.engine = engine;
    this.formats = [...formats, 'wasm', 'wat'];
    this.revision = revision;
    this.supportsLinux = !!linux;
    const [major, minor] = version?.split('.').map(Number) || [];
    this.threads = this.supportsLinux && (major > 2 || (major === 2 && minor >= 4));
    this.name = revision ? (engine === 'Nim' ? 'Nim devel' : 'Nimony HEAD') : name || `${engine} ${version}`;
    this.label = revision ? `${this.name} · ${version} · ${revision.slice(0, 7)}` : this.name;
    this.files = Object.entries(files).map(([name, meta]) => {
      const url = new URL(`${meta.folder || id}/${name}?v=${meta.sha256}`, base).href;
      if (!store.files.has(url)) store.files.set(url, new Component(name, url, meta, update));
      return store.files.get(url);
    });
    this.update = update;
    this.verified = false;
    this.stage = this.removalError = '';
    this.failure = null;
  }

  // The download manager owns the installation. A duplicate pane shares
  // its components, but controls its own worker, queue slot and cancellation.
  fork() {
    return Object.assign(Object.create(this.installation), { stage: '', failure: null, request: null });
  }

  // The library browser reads verified source archives without executing the compiler.
  async readFile(name, signal) {
    const file = this.files.find(f => f.name === name);
    if (!file) throw Error(`Missing library component: ${name}`);
    const job = this.fork();
    try {
      const [data] = await job.load(signal, [], [file]);
      return data;
    } finally {
      file.release(job);
      this.update();
    }
  }

  layersFor(linux) {
    if (!linux || !this.supportsLinux) return [];
    const { core, display, audio, smp } = this.store.layers;
    return [core, linux.display && display, linux.audio && audio, linux.mode === 'smp' && smp].filter(Boolean);
  }

  filesFor(format, linux) {
    if (format === 'run' && linux && this.supportsLinux) {
      return this.files.filter(file => !file.folder).concat(this.layersFor(linux).flatMap(layer => layer.files));
    }
    return !format || ['run', 'wasm', 'wat'].includes(format) ? this.files : this.files.filter(file => !file.folder);
  }

  get error() { return this.failure?.message || ''; }

  canRetry(job) {
    return job.failure?.retries?.some(token => token.file.retries.get(this) === token) ?? false;
  }

  get memory() { return this.files.some(f => f.memory); }
  get complete() { return this.files.every(f => f.memory || f.cached); }
  get installed() { return this.complete && this.verified; }
  get hasFrontend() { return this.files.some(f => !f.folder && f.cached); }
  get cached() { return this.hasFrontend || this.store.sdkRow === this.installation ? sizeOf([this]) : 0; }
  get partial() { return this.cached || this.files.some(f => !f.folder && f.memory); }
  get missing() { return sizeOf([this], true); }
  get size() { return this.complete ? this.files.reduce((sum, f) => sum + f.size, 0) : this.missing; }
  get bytes() { return this.downloading?.reduce((sum, f) => sum + f.bytes, 0); }

  get status() {
    if (this.stage === 'Downloading') {
      return `${Math.floor(this.bytes * 100 / this.transferSize)}% · ${mb(this.bytes)} / ${mb(this.transferSize)}`;
    }
    if (this.stage === 'Queued') return this.stage;
    if (this.stage) return this.stage + '…';
    if (this.installed) return this.memory ? 'This tab only' : 'Downloaded';
    if (this.complete && this.memory) return 'This tab only · Not verified';
    if (this.complete) return `Cached · ${mb(this.cached)} · Not verified`;
    if (!this.cached && this.partial) return `Partial · This tab only · ${mb(this.missing)} remaining`;
    return this.cached ? `Partial · ${mb(this.cached)} cached · ${mb(this.missing)} remaining` : 'Not downloaded';
  }

  clearRetries() {
    this.failure = null;
    for (const file of this.files) file.retries.delete(this);
  }

  async remove() {
    this.removalError = '';
    try {
      await this.store.lock(() => this.store.remove(this));
      if (!this.removalError) this.clearRetries();
    } catch (error) {
      this.removalError = error?.message || 'Could not remove all cached files.';
    }
    this.update();
  }

  async download(files, signal) {
    this.stage = 'Downloading';
    this.downloading = files;
    this.transferSize = files.reduce((sum, f) => sum + f.size, 0);
    const cancelled = new Promise((_, reject) => { signal.onabort = () => reject(signal.reason); });
    try {
      const downloads = Promise.all(files.map(async file => {
        try { return await file.prepare(this); }
        catch (cause) {
          // A shared request can serve jobs for different Nim installations.
          // Attribute errors per consumer, not on the shared promise.
          const error = new Error(cause?.message || 'Download failed.', { cause });
          error.component = file;
          throw error;
        }
      }));
      this.update();
      return await Promise.race([downloads, cancelled]);
    } finally {
      signal.onabort = null;
    }
  }

  // Network requests run outside the lock. Refresh both before choosing files
  // to fetch and before writing: another tab may install or remove the SDK.
  async load(signal, transfer, files) {
    if (files.every(f => f.memory)) {
      this.markLoaded(files);
      return files.map(f => f.memory);
    }
    const data = new Map(), repairs = new Set();
    for (;;) {
      this.stage = 'Loading';
      this.update();
      const missing = await this.store.lock(async () => {
        let persistent;
        try { persistent = await this.store.refresh(); } catch { /* Use memory if enumeration fails. */ }
        signal.throwIfAborted();
        // For a new frontend, defer reading the shared SDK until the frontend
        // is ready. A cancelled download should not allocate or copy the SDK.
        if (persistent && !this.hasFrontend && !data.size) {
          const needed = files.filter(f => !f.cached && !f.memory);
          if (needed.length) return needed;
        }
        await Promise.all(files.map(async file => {
          if (data.has(file)) return;
          if (file.memory) return data.set(file, file.memory);
          if (!persistent) return;
          const buffer = await file.readCached(this.store.cache);
          if (buffer) {
            transfer.push(buffer);
            return data.set(file, buffer);
          }
          if (file.cached) {
            this.store.invalidate(file);
            repairs.add(file);
          }
        }));
        signal.throwIfAborted();
        const needed = files.filter(f => !data.has(f));
        if (needed.length) return needed;
        if (!persistent || !await this.commit(data, repairs, signal)) {
          for (const file of files) file.memory = data.get(file);
        }
        this.markLoaded(files);
      }, signal);
      signal.throwIfAborted();
      if (!missing) return files.map(f => data.get(f));
      const downloaded = await this.download(missing, signal);
      // A duplicate may be waiting on the same live frontend download.
      // Only transfer private cache reads, never detach a shared buffer.
      missing.forEach((file, i) => data.set(file, downloaded[i]));
    }
  }

  // Retire retries only once verified bytes are available in cache or memory.
  // Loading a frontend alone is a recovery even without the WASI SDK.
  markLoaded(files) {
    for (const file of files) file.retries.clear();
    if (files === this.files) this.installation.verified = true;
  }

  // Called with a fresh inventory and the lock held. Repair existing keys
  // before filling gaps. Roll back only our additions, never another tab's.
  async commit(data, repairs, signal) {
    const additions = [...data.keys()].filter(f => !f.cached);
    const writes = [...repairs].filter(f => f.cached).concat(additions);
    if (!writes.length) return true;
    const added = [];
    try {
      for (const file of writes) {
        await this.store.cache.put(file.url, new Response(data.get(file)));
        if (!file.cached) added.push(file);
        file.cached = true;
        signal.throwIfAborted();
      }
      return true;
    } catch {
      await Promise.allSettled(added.map(f => this.store.cache.delete(f.url)));
      signal.throwIfAborted();
      return false;
    } finally {
      await this.store.changed();
    }
  }

  async install(jobs) {
    // Retry only files requested from this installation. A Linux run or a
    // code generator needs the Nim frontend but not the shared WASI SDK.
    const retries = [this, ...jobs].filter(job => this.canRetry(job))
      .map(job => ({ job, failure: job.failure }));
    const files = new Set(retries.flatMap(({ failure }) => failure.files));
    const required = files.size && files.size < this.files.length ? [...files] : this.files;
    if (await this.runJob(required)) {
      // The pane can start a different run while the dialog is closed.
      for (const { job, failure } of retries) if (job.failure === failure) job.failure = null;
      this.update();
    }
  }

  // No source means install only. A new worker for each execution also resets
  // compiler globals, WASM memory, and the filesystem between programs.
  start(source, format = 'run', flags = '', project = {}, devices) {
    const linux = source !== undefined && format === 'run' ? project.linux : undefined;
    return this.runJob(this.filesFor(format, linux), { source, format, flags, project, devices, linux });
  }

  async runJob(required, { source, format = 'run', flags = '', project, devices, linux } = {}) {
    if (this.stage) return;
    const request = this.request = new AbortController();
    const { signal } = request;
    this.failure = null;
    this.removalError = '';
    let worker, timer, reserved = 0;
    try {
      const options = parseFlags(flags);
      if (format !== 'run' && !this.formats.includes(format)) {
        throw Error(`Unsupported output format for ${this.name}`);
      }
      if (linux) {
        if (!this.supportsLinux) throw Error('This compiler does not support Linux ARM64.');
        if (!jspi) throw Error('Linux requires WebAssembly JSPI. Select WASI or update your browser.');
        if (linux.mode !== 'single' && !this.threads) throw Error('Linux threads require Nim 2.4 or newer.');
        if (linux.mode === 'smp' && !smp) throw Error('Two CPUs require a cross-origin isolated page (COOP/COEP).');
      }
      if (source !== undefined) {
        this.stage = 'Queued';
        this.update();
        const cost = linux?.mode === 'smp' ? capacity : 1;
        await acquireSlot(signal, cost);
        reserved = cost;
        signal.throwIfAborted();
      }
      const transfer = [];
      // Another pane can still see a missing SDK file while we wait for the
      // cache lock. Share the finished download until commit or memory fallback,
      // and release our interest immediately if the load fails or is cancelled.
      const data = await this.load(signal, transfer, required).finally(() => {
        for (const file of required) file.release(this);
      });
      signal.throwIfAborted();
      // A Linux run verifies the requested layers, not a WASI installation.
      for (const layer of this.layersFor(linux)) layer.verified = true;
      if (source === undefined) return true;
      this.stage = 'Starting';
      this.update();
      // v1 ignored format and always ran the source. Also nest the payload so
      // a stale worker served at the new URL cannot read the source or files.
      worker = new Worker(new URL('./worker.js', import.meta.url));
      const files = Object.fromEntries(required.map((file, i) => [file.name, data[i]]));
      return await new Promise((resolve, reject) => {
        signal.onabort = () => resolve();
        const deadline = (seconds = 30) => setTimeout(() =>
          reject(Error(`Execution timed out after ${seconds} seconds.`)), seconds * 1000);
        let startingDisplay = linux?.display;
        // GUI toolkits can embed several MiB of fonts in generated C. Bound
        // that startup separately; never extend a test's execution budget.
        const large = startingDisplay && project.packages?.reduce((n, pkg) => n + pkg.size, 0) >= 4 * 1024 * 1024;
        timer = deadline(large ? 120 : 30);
        worker.onerror = event => reject(Error(event.message || 'Compiler worker stopped.'));
        worker.onmessage = ({ data }) => {
          if (linux && (data.frame || data.pcm)) {
            try {
              if (data.frame) devices?.paint(data.frame);
              else devices?.play(data.pcm);
            } catch (error) { reject(error); }
            return;
          }
          if (!data.stage) {
            if (data.format !== format) return reject(Error('Incompatible compiler worker. Reload the page.'));
            return resolve(data);
          }
          // Once Xwayland is ready, interactive runs last until exit or Stop.
          // Only expected-output tests share a deadline across all guests.
          if (startingDisplay && data.stage === 'Running') {
            startingDisplay = false;
            clearTimeout(timer);
            const testing = project.cases?.[0]?.expected !== undefined;
            timer = testing ? deadline() : undefined;
          }
          this.stage = data.stage;
          this.update();
        };
        const job = { engine: this.engine, files, source, format, options,
          project: this.engine === 'Nim' ? { ...project, linux } : { cases: project.cases } };
        devices?.connect(worker);
        worker.postMessage({ job }, required.every(f => f.memory) ? [] : transfer);
      });
    } catch (error) {
      if (!signal.aborted) {
        // Only the reported failure needs a retry, not every sibling request
        // that was aborted when the first download failed.
        if (error.component) {
          const owner = this.store.layers[error.component.layer] || this.installation;
          error.retries = [error.component.retryFor(owner)];
          error.files = owner.files.filter(f => required.includes(f));
        } else if (source === undefined) {
          // A manager operation can fail before any download (e.g. Web Locks).
          // Keep it actionable until every requested component has recovered.
          error.retries = required.map(file => file.retryFor(this.installation));
          error.files = required;
        }
        this.failure = error;
      }
    } finally {
      clearTimeout(timer);
      request.abort();
      this.request = null;
      worker?.terminate();
      available += reserved;
      schedule();
      this.stage = '';
      this.update();
    }
  }
}
