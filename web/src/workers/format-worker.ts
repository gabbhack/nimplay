import { ansiColor, protocol } from './protocol.ts';
import type { WorkerReply } from '../infrastructure/worker-replies.ts';
import { record } from './requests.ts';

// One module per worker. Only the formatter and its manifest cross the network.
const base = new URL('../compilers/nimpretty/', self.location.href);
const unavailable = 'Formatter unavailable. Connect or build it with tools/formatter.py.';

async function component(cache: Cache | undefined, name: string, metadata: unknown) {
  if (!record(metadata)) throw Error(unavailable);
  const { size, sha256 } = metadata;
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw Error(unavailable);
  const url = new URL(`${name}?v=${sha256}`, base);
  async function verified(response: Response | undefined) {
    if (!response?.ok) return;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== size) return;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') === sha256) return bytes;
  }
  try {
    const cached = await verified(await cache?.match(url));
    if (cached) return cached;
  } catch {
    /* Repair unreadable entries from the network. */
  }
  // Each format starts a new worker. A failed HTTP response can outlive it.
  const response = await fetch(new URL(`../../artifacts/sha256/${sha256}/${name}`, base), {
    cache: 'reload',
  });
  if (!response.ok) throw Error(unavailable);
  const bytes = await verified(response);
  if (!bytes) throw Error(`Checksum mismatch: ${name}`);
  try {
    await cache?.put(url, new Response(bytes));
  } catch {
    /* Storage is optional. */
  }
  return bytes;
}

async function format(source: string) {
  if (!('subtle' in crypto)) throw Error('Formatting requires HTTPS or localhost.');
  let cache: Cache | undefined;
  try {
    cache = await caches.open('nimplay-nimpretty-v1');
  } catch {
    /* Private browsing. */
  }
  const manifest = new URL('manifest.json', base);
  // Fall back offline, but respect a missing build (HTTP 404) on this host.
  const response = await fetch(manifest, { cache: 'no-cache' }).catch(() => cache?.match(manifest));
  if (!response?.ok) throw Error(unavailable);
  const metadata: unknown = await response.clone().json();
  if (!record(metadata) || !record(metadata.files)) throw Error(unavailable);
  const { files } = metadata;
  const [js, wasmBinary] = await Promise.all([
    component(cache, 'nimpretty.js', files['nimpretty.js']),
    component(cache, 'nimpretty.wasm', files['nimpretty.wasm']),
  ]);
  try {
    await cache?.put(manifest, response);
  } catch {
    /* Keep formatting online. */
  }
  const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  try {
    importScripts(url);
  } finally {
    URL.revokeObjectURL(url);
  }

  let error: string | undefined;
  const tool = await self.createTool({
    wasmBinary,
    printErr(line) {
      const text = line.replace(ansiColor, '').replace('/tmp/input.nim', '');
      if (text.includes('Error:')) error = text;
    },
  });
  tool.FS.writeFile('/tmp/input.nim', source);
  const code = tool.callMain([]);
  if (code || error) throw Error(error || 'nimpretty could not format this module.');
  return new TextDecoder('utf-8', { fatal: true }).decode(tool.FS.readFile('/tmp/output.nim'));
}

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  try {
    if (
      !record(data) ||
      data.version !== protocol ||
      data.type !== 'format' ||
      typeof data.source !== 'string'
    ) {
      throw Error('Incompatible formatter client. Reload the page.');
    }
    postMessage({
      version: protocol,
      type: 'formatted',
      output: await format(data.source),
    } satisfies WorkerReply);
  } catch (error) {
    postMessage({
      version: protocol,
      type: 'error',
      error: error instanceof Error && !(error instanceof TypeError) ? error.message : unavailable,
    } satisfies WorkerReply);
  }
};
