import { ansiColor, protocol } from './protocol.ts';
import type { WorkerReply } from '../infrastructure/worker-replies.ts';
import { BodyReadError, readVerified, remoteOptions } from '../infrastructure/artifacts.ts';
import { IntegrityError } from '../infrastructure/catalog.ts';
import { denseArray, record } from './requests.ts';

declare const __NIMPLAY_ARTIFACT_BASE__: string;

// One module per worker. Only the formatter and its manifest cross the network.
const base = new URL('../compilers/nimpretty/', self.location.href);
const unavailable = 'Formatter unavailable. Connect or build it with tools/formatter.py.';

async function component(cache: Cache | undefined, name: string, metadata: unknown, retry: string[]) {
  if (!record(metadata)) throw Error(unavailable);
  const { size, sha256 } = metadata;
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 512 * 1024 * 1024 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw Error(unavailable);
  const url = new URL(`${name}?v=${sha256}`, base);
  const meta = { size, sha256 };
  const key = sha256 + '/' + name;
  const remote = __NIMPLAY_ARTIFACT_BASE__;
  const repair = retry.includes(key);
  function integrity(reload: boolean) {
    if (remote && (reload || repair))
      postMessage({ version: protocol, type: 'formatter-integrity', key, reload } satisfies WorkerReply);
  }
  try {
    const cached = await cache?.match(url);
    if (cached?.ok && cached.body) {
      const bytes = await readVerified(cached.body, name, meta);
      integrity(false);
      return bytes;
    }
  } catch {
    /* Repair unreadable entries from the network. */
  }
  const response = remote
    ? await fetch(remote + key, remoteOptions(repair)).catch(() => undefined)
    : await fetch(url, { cache: 'no-store' });
  if (!response?.ok || !response.body) {
    integrity(true);
    throw Error(unavailable);
  }
  const bytes = await readVerified(response.body, name, meta).catch((error: unknown) => {
    if (error instanceof BodyReadError || error instanceof IntegrityError) integrity(true);
    if (error instanceof IntegrityError) throw Error(`Checksum mismatch: ${name}`);
    throw error;
  });
  integrity(false);
  try {
    await cache?.put(url, new Response(bytes));
  } catch {
    /* Storage is optional. */
  }
  return bytes;
}

async function format(source: string, retry: string[]) {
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
    component(cache, 'nimpretty.js', files['nimpretty.js'], retry),
    component(cache, 'nimpretty.wasm', files['nimpretty.wasm'], retry),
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
      typeof data.source !== 'string' ||
      !denseArray(data.retry) ||
      !data.retry.every((key): key is string => typeof key === 'string')
    ) {
      throw Error('Incompatible formatter client. Reload the page.');
    }
    postMessage({
      version: protocol,
      type: 'formatted',
      output: await format(data.source, data.retry),
    } satisfies WorkerReply);
  } catch (error) {
    postMessage({
      version: protocol,
      type: 'error',
      error: error instanceof Error && !(error instanceof TypeError) ? error.message : unavailable,
    } satisfies WorkerReply);
  }
};
