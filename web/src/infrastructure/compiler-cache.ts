import * as Effect from 'effect/Effect';
import { runtime } from '../application/runtime.ts';
import type { CompilerSpec, CompilerFile } from '../domain/compiler.ts';
import { CompilerTask, asError, mb } from '../application/run-job.ts';
import type { RunInput } from '../workers/protocol.ts';
import { readCatalog } from './catalog.ts';

type Layer = NonNullable<CompilerFile['layer']>;
type Update = () => void;
type Linux = RunInput['linux'];
type LayerSpec = {
  id: 'linux';
  engine: 'Linux';
  name: string;
  layer: Layer;
  files: CompilerSpec['files'];
};

// A digest in each cache key keeps rebuilds separate. Inventory reports
// completeness; only loading and checking the bytes verifies an installation.
const base = new URL('compilers/', document.baseURI);
const cacheName = 'nimplay-compilers-v1';
const channel = base.pathname === '/compilers/' ? cacheName : cacheName + ':' + base.pathname;
const revisionKey = channel + ':catalog';

export let cacheChanges: BroadcastChannel | undefined;
try {
  cacheChanges = new BroadcastChannel(channel);
} catch {
  /* Optional cross-tab updates. */
}

async function sha256(bytes: BufferSource) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function catalog(update: Update) {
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
  const store = new Installations(readCatalog(entries), update);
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
  // A cold ManagedRuntime may start a later fiber before the first caller.
  // Initialize it before exposing any jobs to keep admission in click order.
  await runtime.runtime();
  return store.items;
}

export async function refreshCache(items: Installation[], change?: { revision: string; removed?: string }) {
  const store = items[0]?.store;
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

// A shared SDK component is the same object in every compiler that uses it.
// Count its bytes once, not once per pane or per entry in the manager.
export function sizeOf(items: { files: Component[] }[], missing = false) {
  const files = new Set(items.flatMap((c) => c.files));
  let size = 0;
  for (const f of files) if (missing ? !f.cached && !f.memory : f.cached) size += f.size;
  return size;
}

export function downloadSize(
  panes: {
    compiler: Pick<Installation, 'filesFor'>;
    format: string;
    linux?: Linux;
  }[],
) {
  return sizeOf(
    panes.map(({ compiler, format, linux }) => ({ files: compiler.filesFor(format, linux) })),
    true,
  );
}

class Installations {
  readonly files = new Map<string, Component>();
  readonly items: Installation[];
  readonly inventory: Installation[];
  readonly layers: Partial<Record<Layer, Installation>> = {};
  cache: Cache | null = null;
  sdkRow: Installation | undefined;
  revision = '';

  constructor(entries: readonly CompilerSpec[], update: Update) {
    // Standalone download rows: Linux components are shared across versions,
    // not required for a WASI installation and removable independently.
    const labels = {
      core: 'Linux ARM64',
      display: 'Linux · SDL2 / SDL3 / X11',
      audio: 'Linux · ALSA',
      smp: 'Linux · SMP',
    };
    const assets = entries.find((c) => c.linux)?.linux;
    if (assets) {
      for (const layer of Object.keys(labels) as Layer[]) {
        const name = labels[layer];
        const files = Object.fromEntries(Object.entries(assets).filter(([, meta]) => meta.layer === layer));
        this.layers[layer] = new Installation(
          { id: 'linux', engine: 'Linux', layer, name, files },
          update,
          this,
        );
      }
    }
    this.items = entries.map((entry) => new Installation(entry, update, this));
    this.inventory = this.items.concat(Object.values(this.layers));
  }

  async lock<A>(action: () => Promise<A>, signal?: AbortSignal): Promise<A> {
    return this.cache ? navigator.locks.request(cacheName, signal ? { signal } : {}, action) : action();
  }

  // Called under the origin-wide lock before reading, committing or removing.
  // Only the active catalog may prune keys. Keep current partial installations
  // so they can be verified and resumed, including after an interrupted repair.
  async refresh(prune = false) {
    const cache = this.cache;
    if (!cache) return false;
    if (localStorage.getItem(revisionKey) !== this.revision) {
      this.cache = null;
      for (const file of this.files.values()) file.cached = false;
      return false;
    }
    const keys = new Set((await cache.keys()).map((req) => req.url));
    for (const file of this.files.values()) file.cached = keys.delete(file.url);
    // If deletion leaves only SDK files, keep them removable on the last
    // frontend's row (or one Nim row on reload), not on every Nim version.
    this.sdkRow =
      this.items.find((c) => c.engine === 'Nim' && c.hasFrontend) ||
      this.sdkRow ||
      this.items.find((c) => c.engine === 'Nim');
    for (const item of this.inventory) {
      // Restoring the SDK can fill the last gap in another compiler. Its
      // remaining files have not been checked by the restoring compiler.
      if (!item.complete) item.verified = false;
      if (!item.cached) item.removalError = '';
    }
    if (prune) {
      // Older releases share one cache across deployments. Every component
      // is exactly one directory below this deployment's compilers/ URL.
      const stale = [...keys].filter((url) => new URL('../', url).href === base.href);
      await Promise.all(stale.map((url) => cache.delete(url)));
    }
    return true;
  }

  invalidate(file: Component) {
    // A run can mix a frontend with independent Linux layers, and a
    // shared WASI component can belong to more than one installation.
    for (const item of this.inventory) {
      if (item.files.includes(file)) item.verified = false;
    }
  }

  async changed(removing?: Installation) {
    try {
      await this.refresh();
    } catch {
      /* Keep individually confirmed changes. */
    }
    const removed = removing && !removing.cached ? removing.cacheId : null;
    cacheChanges?.postMessage({ revision: this.revision, removed });
  }

  // Never delete an SDK still referenced by another frontend, including a
  // resumable one. If the inventory is unavailable, do not guess ownership.
  async remove(item: Installation) {
    const others = this.inventory.filter((c) => c !== item);
    const local = new Set(
      others.filter((c) => c.files.some((f) => !f.folder && f.memory)).flatMap((c) => c.files),
    );
    for (const file of item.files) if (!local.has(file)) file.memory = null;
    const cache = this.cache;
    if (!cache) return;
    try {
      if (!(await this.refresh())) return;
      const keep = new Set(others.filter((c) => c.hasFrontend).flatMap((c) => c.files));
      await Promise.all(
        item.files
          .filter((f) => f.cached && !keep.has(f))
          .map(async (file) => {
            try {
              await cache.delete(file.url);
              file.cached = false;
            } catch {
              /* Leave failed deletions visible for Retry removal. */
            }
          }),
      );
      await this.changed(item);
    } catch {
      /* Keep the last known inventory if storage becomes unavailable. */
    }
    if (item.cached) item.removalError = 'Could not remove all cached files.';
  }
}

export class Component {
  readonly name: string;
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
  readonly layer: Layer | undefined;
  readonly folder: string | undefined;
  readonly update: Update;
  private readonly consumers = new Set<CompilerTask>();
  private request: AbortController | null = null;
  private pending: Promise<ArrayBuffer> | null = null;
  memory: ArrayBuffer | null = null;
  cached = false;
  bytes = 0;

  constructor(name: string, url: string, meta: CompilerFile, update: Update) {
    this.name = name;
    this.url = url;
    this.update = update;
    this.size = meta.size;
    this.sha256 = meta.sha256;
    this.layer = meta.layer;
    this.folder = meta.folder;
  }

  readonly retries = new Map<Installation, { file: Component }>();
  retryFor(installation: Installation) {
    // A component may be shared by several installations. Keep one retry
    // token per owner, without retaining any pane or its historical errors.
    const current = this.retries.get(installation);
    if (current) return current;
    const token = { file: this };
    this.retries.set(installation, token);
    return token;
  }

  // Only active loads have tab-local consumers. Persistent ownership is
  // determined by the inventory under the cache lock, not this set.
  prepare(item: CompilerTask) {
    this.consumers.add(item);
    if (!this.pending) {
      this.bytes = 0;
      const request = (this.request = new AbortController());
      this.pending = this.download(request.signal).finally(() => request.abort());
    }
    return this.pending;
  }

  release(item: CompilerTask) {
    if (this.consumers.delete(item) && !this.consumers.size) {
      this.request?.abort();
      this.pending = this.request = null;
    }
  }

  async verified(buffer: BufferSource) {
    return (
      buffer.byteLength === this.size && (!('subtle' in crypto) || (await sha256(buffer)) === this.sha256)
    );
  }

  // Never trust a cache key (or a previous read) for bytes that will be
  // executed. Only pass this exact checked buffer on to the worker.
  async readCached(cache: Cache | null) {
    try {
      const response = await cache?.match(this.url);
      if (response) {
        const buffer = await response.arrayBuffer();
        if (await this.verified(buffer)) return buffer;
      }
    } catch {
      /* An unreadable response needs the same repair as corrupt bytes. */
    }
  }

  async download(signal: AbortSignal) {
    const response = await fetch(this.url, { signal, cache: 'no-store' });
    if (!response.ok || !response.body) throw Error(`${this.name}: HTTP ${response.status}`);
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
    if (!(await this.verified(buffer))) throw Error(`Checksum mismatch: ${this.name}`);
    return buffer.buffer;
  }
}

export class Installation extends CompilerTask {
  readonly installation: Installation = this;
  readonly store: Installations;
  readonly id: string;
  readonly cacheId: string;
  readonly engine: CompilerSpec['engine'] | 'Linux';
  readonly formats: string[];
  readonly revision: string | undefined;
  readonly supportsLinux: boolean;
  readonly threads: boolean;
  readonly name: string;
  readonly label: string;
  readonly files: Component[];
  verified = false;
  removalError = '';

  constructor(spec: CompilerSpec | LayerSpec, update: Update, store: Installations) {
    super(update);
    const { id, engine, files } = spec;
    const { layer, name } = spec.engine === 'Linux' ? spec : { layer: undefined, name: undefined };
    const { version, revision, formats, linux } =
      spec.engine === 'Linux' ? { version: '', revision: undefined, formats: [], linux: undefined } : spec;
    this.store = store;
    this.id = id;
    // Linux layers share the same URL directory but are removed independently.
    this.cacheId = layer ? `${id}:${layer}` : id;
    this.engine = engine;
    this.formats = [...formats, 'wasm', 'wat'];
    this.revision = revision;
    this.supportsLinux = !!linux;
    const [major = 0, minor = 0] = version.split('.').map(Number);
    this.threads = this.supportsLinux && (major > 2 || (major === 2 && minor >= 4));
    this.name = revision ? (engine === 'Nim' ? 'Nim devel' : 'Nimony HEAD') : name || `${engine} ${version}`;
    this.label = revision ? `${this.name} · ${version} · ${revision.slice(0, 7)}` : this.name;
    this.files = Object.entries(files).map(([name, meta]) => {
      const url = new URL(`${meta.folder || id}/${name}?v=${meta.sha256}`, base).href;
      const cached = store.files.get(url);
      if (cached) return cached;
      const file = new Component(name, url, meta, update);
      store.files.set(url, file);
      return file;
    });
  }

  // The library browser reads verified source archives without executing the compiler.
  async readFile(name: string, signal: AbortSignal) {
    const file = this.files.find((f) => f.name === name);
    if (!file) throw Error(`Missing library component: ${name}`);
    const job = this.fork();
    try {
      const data = (await this.load(job, signal, [], [file])).get(file);
      if (!data) throw Error(`Missing library component: ${name}`);
      return data;
    } finally {
      file.release(job);
      this.update();
    }
  }

  layersFor(linux?: Linux): Installation[] {
    if (!linux || !this.supportsLinux) return [];
    const { core, display, audio, smp } = this.store.layers;
    return [core, linux.display && display, linux.audio && audio, linux.mode === 'smp' && smp].filter(
      (item): item is Installation => !!item,
    );
  }

  filesFor(format: string, linux?: Linux) {
    const linuxRun = format === 'run' && linux && this.supportsLinux;
    const wasiRun = format === 'run' && !linuxRun;
    if (this.engine === 'Nimony' || !format || (wasiRun && !this.onlyIndexMissing)) return this.files;
    const wasi = wasiRun || format === 'wasm' || format === 'wat';
    const files = this.files.filter((f) => f.name !== 'stdlib.json' && (wasi || !f.folder));
    if (linuxRun) files.push(...this.layersFor(linux).flatMap((layer) => layer.files));
    return files;
  }

  canRetry(job: CompilerTask) {
    return job.failure?.retries?.some((token) => token.file.retries.get(this) === token) ?? false;
  }

  get memory() {
    return this.files.some((f) => f.memory);
  }
  get complete() {
    return this.files.every((f) => f.memory || f.cached);
  }
  private get onlyIndexMissing() {
    return !this.complete && this.files.every((f) => f.memory || f.cached || f.name === 'stdlib.json');
  }
  get installed() {
    return this.complete && this.verified;
  }
  get hasFrontend() {
    return this.files.some((f) => !f.folder && f.cached);
  }
  get cached() {
    return this.hasFrontend || this.store.sdkRow === this.installation ? sizeOf([this]) : 0;
  }
  get partial() {
    return this.cached || this.files.some((f) => !f.folder && f.memory);
  }
  get missing() {
    return sizeOf([this], true);
  }
  get size() {
    return this.complete ? this.files.reduce((sum, f) => sum + f.size, 0) : this.missing;
  }

  get idleStatus() {
    if (this.installed) return this.memory ? 'This tab only' : 'Downloaded';
    if (this.complete && this.memory) return 'This tab only · Not verified';
    if (this.complete) return `Cached · ${mb(this.cached)} · Not verified`;
    if (!this.partial) return 'Not downloaded';
    const saved = this.cached ? `${mb(this.cached)} cached` : 'This tab only';
    const remaining = this.onlyIndexMissing ? 'Library index missing' : `${mb(this.missing)} remaining`;
    return `Partial · ${saved} · ${remaining}`;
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
      this.removalError = asError(error).message || 'Could not remove all cached files.';
    }
    this.update();
  }

  private async download(job: CompilerTask, files: Component[], signal: AbortSignal) {
    job.stage = 'Downloading';
    job.downloading = files;
    job.transferSize = files.reduce((sum, f) => sum + f.size, 0);
    const cancelled = new Promise<never>((_, reject) => {
      signal.onabort = () => reject(asError(signal.reason));
    });
    try {
      const downloads = Promise.all(
        files.map(async (file) => {
          try {
            return [file, await file.prepare(job)] as const;
          } catch (cause) {
            // A shared request can serve jobs for different Nim installations.
            // Attribute errors per consumer, not on the shared promise.
            throw Object.assign(Error(asError(cause).message || 'Download failed.', { cause }), {
              component: file,
            });
          }
        }),
      );
      job.update();
      return await Promise.race([downloads, cancelled]);
    } finally {
      signal.onabort = null;
    }
  }

  // Network requests run outside the lock. Refresh both before choosing files
  // to fetch and before writing: another tab may install or remove the SDK.
  private async load(
    job: CompilerTask,
    signal: AbortSignal,
    transfer: ArrayBuffer[],
    files: Component[],
    optional?: Component,
  ) {
    const data = new Map<Component, ArrayBuffer>(),
      repairs = new Set<Component>();
    for (const file of files) if (file.memory) data.set(file, file.memory);
    if (data.size === files.length) {
      this.markLoaded(files);
      return data;
    }
    for (;;) {
      job.stage = 'Loading';
      job.update();
      const missing = await this.store.lock(async () => {
        let persistent = false;
        try {
          persistent = await this.store.refresh();
        } catch {
          /* Use memory if enumeration fails. */
        }
        signal.throwIfAborted();
        // For a new frontend, defer reading the shared SDK until the frontend
        // is ready. A cancelled download should not allocate or copy the SDK.
        if (persistent && !this.hasFrontend) {
          const needed = files.filter((f) => !data.has(f) && !f.cached && !f.memory);
          if (needed.length) return needed;
        }
        await Promise.all(
          files.map(async (file) => {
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
          }),
        );
        signal.throwIfAborted();
        const needed = files.filter((f) => !data.has(f));
        if (needed.length) return needed;
        if (!persistent || !(await this.commit(data, repairs, signal))) {
          transfer.length = 0;
          for (const [file, bytes] of data) file.memory = bytes;
        }
        this.markLoaded(files);
      }, signal);
      signal.throwIfAborted();
      if (!missing) return data;
      const downloaded = await this.download(job, missing, signal).catch((error: unknown) => {
        if (!optional || !(error instanceof Error && 'component' in error && error.component === optional))
          throw error;
        repairs.delete(optional);
        files = files.filter((file) => file !== optional);
        return [];
      });
      // A duplicate may be waiting on the same live frontend download.
      // Only transfer private cache reads, never detach a shared buffer.
      for (const [file, bytes] of downloaded) data.set(file, bytes);
    }
  }

  // Retire retries only once verified bytes are available in cache or memory.
  // Loading a frontend alone is a recovery even without the WASI SDK.
  private markLoaded(files: Component[]) {
    for (const file of files) file.retries.clear();
    if (files === this.files) this.installation.verified = true;
  }

  // Called with a fresh inventory and the lock held. Repair existing keys
  // before filling gaps. Roll back only our additions, never another tab's.
  private async commit(data: Map<Component, ArrayBuffer>, repairs: Set<Component>, signal: AbortSignal) {
    const cache = this.store.cache;
    if (!cache) return false;
    const additions = [...data.keys()].filter((f) => !f.cached);
    const writes = [...repairs].filter((f) => f.cached).concat(additions);
    if (!writes.length) return true;
    const added: Component[] = [];
    try {
      for (const file of writes) {
        await cache.put(file.url, new Response(data.get(file)));
        if (!file.cached) added.push(file);
        file.cached = true;
        signal.throwIfAborted();
      }
      return true;
    } catch {
      await Promise.allSettled(added.map((f) => cache.delete(f.url)));
      signal.throwIfAborted();
      return false;
    } finally {
      await this.store.changed();
    }
  }

  ensureFiles(job: CompilerTask, required: Component[], install = false) {
    return Effect.async<{ files: Record<string, ArrayBuffer>; transfer: ArrayBuffer[] }, Error>(
      (resume, signal) => {
        const transfer: ArrayBuffer[] = [];
        // A WASI run normally completes the installation, but executing a
        // program never needs the library browser's source index.
        const optional = install ? undefined : required.find((f) => f.name === 'stdlib.json');
        const done = this.load(job, signal, transfer, required, optional)
          .finally(() => {
            for (const file of required) file.release(job);
          })
          .then(
            (data) => {
              const files = Object.fromEntries([...data].map(([file, bytes]) => [file.name, bytes]));
              resume(Effect.succeed({ files, transfer }));
            },
            (cause: unknown) => resume(Effect.fail(asError(cause))),
          );
        // Wait for a cancelled cache write to finish its rollback before freeing the slot.
        return Effect.promise(() => done);
      },
    );
  }

  async install(jobs: CompilerTask[] = []) {
    if (this.request) return;
    this.removalError = '';
    // Retry only files requested from this installation. A Linux run or a
    // code generator needs the Nim frontend but not the shared WASI SDK.
    const retries = [this, ...jobs]
      .filter((job) => this.canRetry(job))
      .map((job) => ({ job, failure: job.failure }));
    const files = new Set(retries.flatMap(({ failure }) => failure?.files ?? []));
    const required = files.size && files.size < this.files.length ? [...files] : this.files;
    if (await this.perform(required, 'Loading', this.ensureFiles(this, required, true))) {
      // The pane can start a different run while the dialog is closed.
      for (const { job, failure } of retries) if (job.failure === failure) job.failure = null;
      this.update();
    }
  }
}
