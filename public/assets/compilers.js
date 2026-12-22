// A package is either complete, or not installed. Use a digest in the cache
// key so a rebuild of the same compiler version cannot mix incompatible files.
export const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';
const base = new URL('../compilers/', import.meta.url);
let cache;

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
  const bundles = new Map();
  const items = (await res.json()).map(entry => new Compiler(entry, update, bundles));
  try {
    cache = await caches.open('nimplay-compilers-v1');
    const keys = new Set((await cache.keys()).map(req => req.url));
    for (const part of bundles.values()) part.installed = part.files.every(f => keys.has(f.url));
    // Resolve every complete installation before pruning shared or stale files.
    for (const item of items) {
      if (item.installed) for (const part of item.parts) part.users.add(item);
    }
    for (const part of bundles.values()) {
      if (!part.users.size) part.installed = false;
      else for (const file of part.files) keys.delete(file.url);
    }
    await Promise.all([...keys].map(url => cache.delete(url)));
  } catch {
    // Private windows and non-HTTPS development hosts can lack Cache Storage.
    cache = null;
    for (const part of bundles.values()) part.installed = false;
  }
  return items;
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
    this.users = new Set();
    this.update = update;
  }

  async release(item) {
    this.users.delete(item);
    if (this.users.size) return;
    this.request?.abort();
    await this.pending?.catch(() => {});
    if (this.users.size) return;
    this.installed = false;
    this.memory = null;
    if (cache) await Promise.all(this.files.map(f => cache.delete(f.url)));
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
    if (crypto.subtle) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
      const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
      if (hex !== file.sha256) throw Error(`Checksum mismatch: ${file.name}`);
    }
    return buffer.buffer;
  }

  install(item) {
    this.users.add(item);
    if (this.installed) return;
    if (!this.pending) {
      this.request = new AbortController();
      this.pending = this.save(this.request.signal).finally(() => {
        // If one file failed, stop the other fetches before a retry.
        this.request.abort();
        this.pending = this.request = null;
      });
    }
    return this.pending;
  }

  async save(signal) {
    this.bytes = 0;
    const data = await Promise.all(this.files.map(f => this.download(f, signal)));
    signal.throwIfAborted();
    if (cache) {
      try {
        for (const [i, file] of this.files.entries()) {
          signal.throwIfAborted();
          await cache.put(file.url, new Response(data[i]));
        }
      } catch {
        signal.throwIfAborted();
        this.memory = data;
      }
    } else this.memory = data;
    signal.throwIfAborted();
    this.installed = true;
  }

  async read() {
    if (this.memory) return this.memory;
    const responses = await Promise.all(this.files.map(f => cache.match(f.url)));
    if (responses.every(Boolean)) return Promise.all(responses.map(r => r.arrayBuffer()));
    this.installed = false;
    throw Error('Cached files were evicted. Download this compiler again.');
  }
}

class Compiler {
  constructor({ id, engine, version, files }, update, bundles) {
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

  get installed() { return this.parts.every(part => part.installed); }
  get memory() { return this.parts.some(part => part.memory); }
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
    await Promise.all(this.parts.map(part => part.release(this)));
    this.error = '';
    this.update();
  }

  async install(signal) {
    this.stage = 'Downloading';
    this.downloadSize = sizeOf([this], true);
    this.downloading = this.parts.filter(p => !p.installed);
    this.update();
    try {
      // Cancelling one consumer must not stop another one's download.
      await Promise.race([
        Promise.all(this.parts.map(part => part.install(this))),
        new Promise((_, reject) => { signal.onabort = () => reject(signal.reason); }),
      ]);
    } catch (error) {
      await this.remove();
      throw error;
    } finally {
      signal.onabort = this.downloading = this.downloadSize = null;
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
      const data = (await Promise.all(this.parts.map(p => p.read()))).flat();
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
