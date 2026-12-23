// A package is either complete, or not installed. Use a digest in the cache
// key so a rebuild of the same compiler version cannot mix incompatible files.
export const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';
const base = new URL('../compilers/', import.meta.url);
const cacheName = 'nimplay-compilers-v1';
let cache;
export let cacheChanges;
try { cacheChanges = new BroadcastChannel(cacheName); } catch { /* Optional cross-tab updates. */ }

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
  const res = await fetch(new URL('index.json', base), { cache: 'no-cache' });
  if (!res.ok) throw Error('Compiler catalog unavailable. Build a compiler before serving NimPlay.');
  const items = (await res.json()).map(entry => new Compiler(entry, update));
  try {
    cache = await caches.open(cacheName);
    await refreshCache(items, true);
  } catch {
    // Private windows and non-HTTPS development hosts can lack Cache Storage.
    cache = null;
    for (const item of items) {
      for (const file of item.files) file.cached = false;
    }
  }
  return items;
}

// A partial package may be in the middle of a write in another tab. Only
// prune obsolete keys; current digest-keyed entries are safe to resume.
export async function refreshCache(items, prune = false) {
  if (!cache) return;
  const keys = new Set((await cache.keys()).map(req => req.url));
  for (const item of items) {
    const installed = item.installed;
    for (const file of item.files) file.cached = keys.delete(file.url);
    if (!installed && item.installed) item.error = '';
    if (!item.cached) item.removalError = '';
  }
  if (prune) await Promise.all([...keys].map(url => cache.delete(url)));
}

// Include concurrent writes from other tabs when possible. If enumeration
// fails, keep the last known state plus individually confirmed changes.
async function cacheChanged(item) {
  try { await refreshCache([item]); } catch { /* Storage is best-effort. */ }
  cacheChanges?.postMessage(item.id);
}

async function verified(file, buffer) {
  if (buffer.byteLength !== file.size) return false;
  if (!crypto.subtle) return true;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === file.sha256;
}

class Compiler {
  constructor({ id, engine, version, formats = [], files }, update) {
    this.id = id;
    this.engine = engine;
    this.formats = formats;
    this.name = `${engine} ${version}`;
    this.files = Object.entries(files).map(([name, meta]) => ({
      name, ...meta, url: new URL(`${id}/${name}?v=${meta.sha256}`, base).href,
    }));
    this.size = this.files.reduce((sum, f) => sum + f.size, 0);
    this.update = update;
    this.stage = '';
    this.error = '';
    this.removalError = '';
  }

  get cached() { return this.files.reduce((sum, f) => sum + (f.cached ? f.size : 0), 0); }
  get installed() { return !!this.memory || this.files.every(f => f.cached); }
  get missing() { return this.installed ? 0 : this.size - this.cached; }

  get status() {
    if (this.stage === 'Downloading') {
      return `${Math.floor(this.bytes * 100 / this.transferSize)}% · ${mb(this.bytes)} / ${mb(this.transferSize)}`;
    }
    if (this.stage === 'Queued') return this.stage;
    if (this.stage) return this.stage + '…';
    if (this.installed) return this.memory ? 'This tab only' : 'Downloaded';
    return this.cached ? `Partial · ${mb(this.cached)} cached · ${mb(this.missing)} remaining` : 'Not downloaded';
  }

  async remove() {
    this.memory = null;
    this.error = '';
    this.removalError = '';
    if (cache) {
      await Promise.all(this.files.map(async file => {
        try {
          await cache.delete(file.url);
          file.cached = false;
        } catch { /* Keep the last known state until the inventory confirms removal. */ }
      }));
      await cacheChanged(this);
      if (this.cached) this.removalError = 'Could not remove all cached files.';
    }
    this.update();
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
    if (!await verified(file, buffer)) throw Error(`Checksum mismatch: ${file.name}`);
    return buffer.buffer;
  }

  async load(signal) {
    if (this.memory) return this.memory;
    const installed = this.installed;
    let evicted = false, readFailed = false;
    const data = await Promise.all(this.files.map(async file => {
      let buffer;
      try {
        const response = await cache?.match(file.url);
        file.cached = !!response;
        if (!response) {
          if (installed) evicted = true;
          return;
        }
        buffer = await response.arrayBuffer();
      } catch {
        // A rejected lookup says nothing about whether the key exists.
        readFailed = true;
        return;
      }
      if (installed || await verified(file, buffer)) return buffer;
    }));
    signal.throwIfAborted();
    if (evicted) {
      await cacheChanged(this);
      throw Error('Cached files were evicted. Download this compiler again.');
    }
    const missing = [...this.files.keys()].filter(i => !data[i]);
    if (!missing.length) return data;
    this.stage = 'Downloading';
    this.transferSize = missing.reduce((sum, i) => sum + this.files[i].size, 0);
    this.bytes = 0;
    this.update();
    await Promise.all(missing.map(async i => {
      data[i] = await this.download(this.files[i], signal);
    }));
    signal.throwIfAborted();
    if (cache) {
      try {
        // Fix existing keys before filling gaps, regardless of lookup order.
        // If even the inventory is unreadable, keep the download in memory
        // rather than risk publishing an incomplete repair as installed.
        if (readFailed) await refreshCache([this]);
        const repairs = missing.filter(i => this.files[i].cached);
        const additions = missing.filter(i => !this.files[i].cached);
        for (const i of repairs.concat(additions)) {
          if (signal.aborted) break;
          await cache.put(this.files[i].url, new Response(data[i]));
          this.files[i].cached = true;
        }
      } catch {
        // An unreadable key may still appear in the inventory after a failed put.
        if (!signal.aborted) this.memory = data;
      }
      await cacheChanged(this);
      signal.throwIfAborted();
    }
    if (!this.installed) this.memory = data;
    return data;
  }

  // No source means install only. A new worker for each execution also resets
  // compiler globals, VM memory, and the filesystem between programs.
  async start(source, format = 'run') {
    if (this.stage) return;
    const request = this.request = new AbortController();
    const { signal } = request;
    this.error = '';
    this.removalError = '';
    let worker, timer, reserved = false;
    try {
      if (format !== 'run' && !this.formats.includes(format)) {
        throw Error(`Unsupported output format for ${this.name}`);
      }
      if (source !== undefined) {
        this.stage = 'Queued';
        this.update();
        await acquireSlot(signal);
        reserved = true;
        signal.throwIfAborted();
      }
      this.stage = 'Loading';
      this.update();
      const data = await this.load(signal);
      signal.throwIfAborted();
      if (source === undefined) return;
      this.stage = 'Starting';
      this.update();
      // v1 ignored format and always ran the source. Also nest the payload so
      // a stale worker served at the new URL cannot read the source or files.
      worker = new Worker(new URL('./worker.js?v=2', import.meta.url));
      const files = Object.fromEntries(this.files.map((file, i) => [file.name, data[i]]));
      return await new Promise((resolve, reject) => {
        signal.onabort = () => resolve();
        timer = setTimeout(() => reject(Error('Execution timed out after 30 seconds.')), 30000);
        worker.onerror = event => reject(Error(event.message || 'Compiler worker stopped.'));
        worker.onmessage = ({ data }) => {
          if (!data.stage) {
            if (data.format !== format) return reject(Error('Incompatible compiler worker. Reload the page.'));
            return resolve(data);
          }
          this.stage = data.stage;
          this.update();
        };
        const job = { engine: this.engine, files, source, format };
        worker.postMessage({ job }, this.memory ? [] : data);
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
