import { archiveTools } from './fflate.ts';
import { denseArray, linuxMode, optionalBoolean, optionalString, record } from '../workers/requests.ts';
import { readProject, validateInputs, type ProjectState, type Pane } from '../domain/project.ts';
import { normalizeFlags } from '../domain/flags.ts';
import { validateLocks, packageLimit, packageNamePattern, packageRef } from '../domain/selection.ts';

function readLinux(value: unknown): Pane['linux'] {
  if (value === undefined) return;
  if (
    !record(value) ||
    !linuxMode(value.mode) ||
    typeof value.display !== 'boolean' ||
    typeof value.audio !== 'boolean'
  )
    throw Error('Invalid Linux options.');
  return { mode: value.mode, display: value.display, audio: value.audio };
}

function readPane(value: unknown) {
  if (!record(value)) throw Error('Invalid pane options.');
  const { id, format, flags, inherit, target, revision } = value;
  if (
    typeof id !== 'string' ||
    !/^[\w.-]{1,128}$/.test(id) ||
    (format !== undefined && (typeof format !== 'string' || !/^[a-z]{1,20}$/.test(format))) ||
    !optionalString(flags) ||
    !optionalBoolean(inherit) ||
    (target !== undefined && (typeof target !== 'string' || target.length > 128)) ||
    (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)))
  )
    throw Error('Invalid pane options.');
  return {
    id,
    ...('format' in value && { format }),
    ...('flags' in value && { flags }),
    ...('inherit' in value && { inherit }),
    ...('target' in value && { target }),
    ...('revision' in value && { revision }),
    ...('linux' in value && { linux: readLinux(value.linux) }),
  };
}

export function readSettings(value: unknown) {
  if (!record(value)) throw Error('Invalid project settings.');
  const { packages, selected, flags } = value;
  if (
    !denseArray(packages) ||
    packages.length > packageLimit ||
    !packages.every((name) => typeof name === 'string') ||
    !denseArray(selected) ||
    selected.length > 6 ||
    typeof flags !== 'string'
  )
    throw Error('Invalid project settings.');
  return {
    packages,
    selected: selected.map(readPane),
    flags,
    ...('locks' in value && { locks: value.locks }),
    ...('inputs' in value && { inputs: value.inputs }),
  };
}

const linkLimit = 1900000;
const payloadLimit = 8 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

function bytes(value: string) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function encode(data: Uint8Array) {
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value));
const encodeJSON = (value: unknown) => encode(jsonBytes(value));
const encodedLength = (data: Uint8Array) => Math.ceil((data.length * 4) / 3);
const decodeJSON = (value: string | null, fallback: unknown = []): unknown =>
  value === null ? fallback : JSON.parse(decoder.decode(bytes(value)));

// Directory imports, saved projects and share links must pass the same checks
// before any open document, compiler selection or dependency is replaced.
export function validateState(value: unknown) {
  if (!record(value)) throw Error('Invalid project.');
  const { selected, flags: global, packages, locks: pins = {}, inputs } = readSettings(value);
  const files = readProject(value.source, value.modules);
  const locks = validateLocks(pins);
  const refs = new Map<string, string | undefined>();
  for (const spec of packages) {
    const [name = '', ref, extra] = spec.split('@', 3);
    if (!packageNamePattern.test(name) || extra !== undefined) throw Error('Invalid package selection.');
    if (ref !== undefined && (ref.length > 128 || !packageRef.test(ref)))
      throw Error('Invalid package version.');
    const pin = Object.hasOwn(locks, name) ? locks[name] : undefined;
    if (ref && pin) {
      if (pin.startsWith('cdn-') || (pin.startsWith('tag-') && !pin.startsWith(`tag-${ref}:`))) {
        throw Error('A Git ref cannot use a different jsDelivr pin.');
      }
    }
    if (refs.has(name) && refs.get(name) !== ref) throw Error('Conflicting package versions.');
    refs.set(name, ref);
  }
  const flags = normalizeFlags(global);
  const panes = selected.map(
    ({ id, format = 'run', flags: local = '', inherit = true, target = '', revision, linux }) => {
      local = normalizeFlags(local);
      if (inherit && flags && local) normalizeFlags(flags + ' ' + local);
      return { id, format, flags: local, inherit, target, revision, linux };
    },
  );
  return { files, selected: panes, packages, flags, locks, inputs: validateInputs(inputs) };
}

async function unpack(value: string): Promise<unknown> {
  const stream = new Blob([bytes(value)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader(),
    chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > payloadLimit) {
      await reader.cancel();
      throw Error('Shared project exceeds 8 MiB.');
    }
    chunks.push(value);
  }
  return JSON.parse(decoder.decode(await new Blob(chunks).arrayBuffer()));
}

// Keep the binary codec and its immutable dictionary out of initial navigation.
function compactTools(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const loading = Promise.all([import('./share-v1.ts'), archiveTools()]);
  // Dynamic imports cannot be cancelled. Stop waiting so a draft or a legacy link can still be used.
  return new Promise<Awaited<typeof loading> | undefined>((resolve) => {
    const stop = () => finish();
    const timer = setTimeout(stop, 10000);
    function finish(tools?: Awaited<typeof loading>) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve(tools);
    }
    signal?.addEventListener('abort', stop, { once: true });
    void loading.then(finish, stop);
  });
}

export class ShareCodecUnavailable extends Error {}

export async function readLink(hash: string, fallback: string, signal?: AbortSignal) {
  if (typeof hash !== 'string' || hash.length > linkLimit) throw Error('Invalid share link.');
  const params = new URLSearchParams(hash.slice(1));
  const compact = params.get('c');
  if (compact !== null) {
    const [, extra] = params.keys();
    if (extra !== undefined || !/^1\.[A-Za-z0-9_-]+$/.test(compact)) throw Error('Invalid compressed link.');
    const data = bytes(compact.slice(2));
    if (encode(data) !== compact.slice(2)) throw Error('Invalid compressed link.');
    const ready = await compactTools(signal);
    signal?.throwIfAborted();
    if (!ready) throw new ShareCodecUnavailable();
    const [codec, tools] = ready;
    return validateState(codec.decompress(data, tools, payloadLimit));
  }
  for (const key of ['b', 'z', 'files', 'i', 'v', 'f', 'o', 'flags', 'p', 'r']) {
    if (params.getAll(key).length > 1) throw Error('Conflicting project data.');
  }
  // Pins belong to the shared selection, never to the recipient's local packages.
  if (params.has('r') && !params.has('p')) throw Error('Invalid package selection.');
  if (params.has('z') && ['b', 'files', 'i'].some((key) => params.has(key)))
    throw Error('Conflicting project data.');
  const zipped = params.get('z'),
    source = params.get('b');
  const payload =
    zipped !== null
      ? await unpack(zipped)
      : {
          source: source !== null ? decoder.decode(bytes(source)) : fallback,
          modules: decodeJSON(params.get('files')),
          inputs: decodeJSON(params.get('i')),
        };
  if (!payload || typeof payload !== 'object') throw Error('Invalid shared project.');
  const ids = params.get('v')?.split(',') ?? [];
  const formats = params.get('f')?.split(',') ?? [];
  if (formats.length > ids.length) throw Error('Missing compiler for requested output format.');
  const options = decodeJSON(params.get('o'));
  if (!Array.isArray(options) || options.length > ids.length || ids.length > 6)
    throw Error('Invalid pane options.');
  const selected = ids.map((id, i) => {
    const pane: unknown = options[i];
    if (pane !== undefined && (!record(pane) || 'id' in pane || 'format' in pane))
      throw Error('Invalid pane options.');
    return { ...pane, id, format: formats[i] };
  });
  const state = validateState({
    ...payload,
    selected,
    flags: params.get('flags') || '',
    packages: params.get('p')?.split(',', packageLimit + 1) ?? [],
    locks: decodeJSON(params.get('r'), {}),
  });
  if (!params.has('b') && !params.has('z') && !params.has('p')) return { ...state, packages: null };
  return state;
}

function settings({ selected, flags, packages, locks }: ProjectState) {
  let payload = '';
  if (selected.length) payload += '&v=' + selected.map((p) => p.id).join(',');
  const formats = selected.map((p) => p.format);
  while (formats.at(-1) === 'run') formats.pop();
  if (formats.length) payload += '&f=' + formats.join(',');
  const options = selected.map(({ flags, inherit, target, revision, linux }) => ({
    ...(flags && { flags }),
    ...(inherit === false && { inherit }),
    ...(target && { target }),
    ...(revision && { revision }),
    ...(linux && { linux }),
  }));
  while (options.length && !Object.keys(options.at(-1) ?? {}).length) options.pop();
  if (options.length) payload += '&o=' + encodeJSON(options);
  if (flags) payload += '&flags=' + encodeURIComponent(flags);
  if (packages.length) payload += '&p=' + packages.join(',');
  if (Object.keys(locks).length) payload += '&r=' + encodeJSON(locks);
  return payload;
}

// In Unicode mode a matched surrogate is unpaired. TextEncoder would replace it with U+FFFD.
export const loneSurrogate = /[\uD800-\uDFFF]/u;

export async function shareURL(
  state: ProjectState,
  base = location.href,
  { legacy = false, signal }: { legacy?: boolean; signal?: AbortSignal } = {},
) {
  const url = new URL(base);
  url.search = '';
  const { source, modules, inputs } = state;
  const rawSource = !loneSurrogate.test(source);
  const binary =
    !legacy &&
    rawSource &&
    !modules.some(([, body]) => loneSurrogate.test(body)) &&
    !inputs.some(({ input, expected }) => loneSurrogate.test(input) || loneSurrogate.test(expected ?? '')) &&
    !state.selected.some(({ target }) => loneSurrogate.test(target ?? ''));
  const tools = binary ? compactTools(signal) : undefined;
  const suffix = settings(state);
  // Compare exact unpadded lengths before allocating any large base64 strings.
  let parts: [string, Uint8Array][] = [];
  let length = Infinity;
  if (rawSource && source.length <= linkLimit) {
    parts.push(['b=', encoder.encode(source)]);
    if (modules.length) parts.push(['&files=', jsonBytes(modules)]);
    if (inputs.length) parts.push(['&i=', jsonBytes(inputs)]);
    length = parts.reduce((n, [key, data]) => n + key.length + encodedLength(data), 0);
  }
  const json = jsonBytes({ source, modules, ...(inputs.length && { inputs }) });
  if (json.length <= payloadLimit && typeof CompressionStream === 'function') {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    if (2 + encodedLength(compressed) < length) {
      parts = [['z=', compressed]];
      length = 2 + encodedLength(compressed);
    }
  }
  const ready = await tools;
  signal?.throwIfAborted();
  let compact;
  if (ready) {
    const [codec, fflate] = ready;
    try {
      compact = await codec.compress(state, fflate, payloadLimit, signal);
    } catch (error) {
      // Some hosts block worker creation. Keep an available legacy link in that case.
      if (signal?.aborted || length + suffix.length > linkLimit) throw error;
    }
  }
  if (compact && 4 + encodedLength(compact) < length + suffix.length) {
    url.hash = 'c=1.' + encode(compact);
  } else {
    if (json.length > payloadLimit && length > linkLimit) throw Error('Shared project exceeds 8 MiB.');
    if (!rawSource && !parts.length) throw Error('Sharing this source requires gzip support.');
    if (length + suffix.length > linkLimit) throw Error('Project is too large for a share link.');
    url.hash = parts.map(([key, data]) => key + encode(data)).join('') + suffix;
  }
  if (url.href.length > linkLimit) throw Error('Project is too large for a share link.');
  return url.href;
}
