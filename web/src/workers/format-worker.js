import { ansiColor, protocol } from './protocol.ts';

// One module per worker. Only the formatter and its manifest cross the network.
const base = new URL('../compilers/nimpretty/', self.location.href);
const unavailable = 'Formatter unavailable. Connect or build it with tools/formatter.py.';

async function component(cache, name, { size, sha256 }) {
  const url = new URL(`${name}?v=${sha256}`, base);
  async function verified(response) {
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
  const response = await fetch(url, { cache: 'no-store' });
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

async function format(source) {
  if (!crypto.subtle) throw Error('Formatting requires HTTPS or localhost.');
  let cache;
  try {
    cache = await caches.open('nimplay-nimpretty-v1');
  } catch {
    /* Private browsing. */
  }
  const manifest = new URL('manifest.json', base);
  // Fall back offline, but respect a missing build (HTTP 404) on this host.
  const response = await fetch(manifest, { cache: 'no-cache' }).catch(() => cache?.match(manifest));
  if (!response?.ok) throw Error(unavailable);
  const { files } = await response.clone().json();
  const [js, wasmBinary] = await Promise.all(
    ['nimpretty.js', 'nimpretty.wasm'].map((name) => component(cache, name, files[name])),
  );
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

  let error;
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

self.onmessage = async ({ data }) => {
  try {
    if (data?.version !== protocol || data.type !== 'format' || typeof data.source !== 'string') {
      throw Error('Incompatible formatter client. Reload the page.');
    }
    postMessage({ version: protocol, type: 'formatted', output: await format(data.source) });
  } catch (error) {
    postMessage({
      version: protocol,
      type: 'error',
      error: error instanceof TypeError ? unavailable : error.message,
    });
  }
};
