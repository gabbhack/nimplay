import * as Schema from 'effect/Schema';
import { record } from '../workers/requests.ts';
import { readProject, validateInputs, type ProjectState } from '../domain/project.ts';
import { normalizeFlags } from '../domain/flags.ts';
import { validateLocks, packageLimit, packageNamePattern, packageRef } from '../domain/selection.ts';

const Pane = Schema.Struct({
  id: Schema.String.pipe(Schema.pattern(/^[\w.-]{1,128}$/)),
  format: Schema.optional(Schema.String.pipe(Schema.pattern(/^[a-z]{1,20}$/))),
  flags: Schema.optional(Schema.String),
  inherit: Schema.optional(Schema.Boolean),
  target: Schema.optional(Schema.String.pipe(Schema.maxLength(128))),
  revision: Schema.optional(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{40}$/))),
  linux: Schema.optional(
    Schema.Struct({
      mode: Schema.Literal('single', 'threads', 'smp'),
      display: Schema.Boolean,
      audio: Schema.Boolean,
    }),
  ),
});

const Settings = Schema.Struct({
  packages: Schema.Array(Schema.String).pipe(Schema.maxItems(packageLimit)),
  selected: Schema.Array(Pane).pipe(Schema.maxItems(6)),
  flags: Schema.String,
  locks: Schema.optional(Schema.Unknown),
  inputs: Schema.optional(Schema.Unknown),
});
export const readSettings = Schema.decodeUnknownSync(Settings);
const decodeProject = Schema.decodeUnknownSync(
  Schema.Struct({
    ...Settings.fields,
    source: Schema.String,
    modules: Schema.Array(Schema.Tuple(Schema.String, Schema.String)),
  }),
);
const linkLimit = 1900000;
const readHash = Schema.decodeUnknownSync(Schema.String.pipe(Schema.maxLength(linkLimit)));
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
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_');
}

const encodeJSON = (value: unknown) => encode(encoder.encode(JSON.stringify(value)));
const decodeJSON = (value: string | null, fallback: unknown = []): unknown =>
  value === null ? fallback : JSON.parse(decoder.decode(bytes(value)));

// Directory imports, saved projects and share links must pass the same checks
// before any open document, compiler selection or dependency is replaced.
export function validateState(value: unknown) {
  const {
    source,
    modules,
    selected,
    flags: global,
    packages,
    locks: pins = {},
    inputs,
  } = decodeProject(value);
  const files = readProject(source, modules);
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

export async function readLink(hash: string, fallback: string) {
  const params = new URLSearchParams(readHash(hash).slice(1));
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

export async function shareURL(
  { source, modules, selected, flags, packages, locks, inputs }: ProjectState,
  base = location.href,
) {
  const url = new URL(base);
  url.search = '';
  // Keep short URLs compatible with the original fragment format. All user
  // content stays after the hash, including in an embedded playground.
  let payload;
  if (typeof CompressionStream === 'function') {
    const json = encoder.encode(JSON.stringify({ source, modules, inputs }));
    if (json.length > payloadLimit) throw Error('Shared project exceeds 8 MiB.');
    if (json.length > 1024) {
      const compressed = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
      const data = new Uint8Array(await new Response(compressed).arrayBuffer());
      if (data.length < json.length - 40) payload = 'z=' + encode(data);
    }
  }
  if (!payload) {
    payload = 'b=' + encode(encoder.encode(source));
    if (modules.length) payload += '&files=' + encodeJSON(modules);
    if (inputs.length) payload += '&i=' + encodeJSON(inputs);
  }
  const formats = selected.map((p) => p.format);
  if (selected.length) payload += '&v=' + selected.map((p) => p.id).join(',');
  if (formats.some((f) => f !== 'run')) payload += '&f=' + formats.join(',');
  if (selected.some((p) => p.flags || p.inherit === false || p.target || p.revision || p.linux)) {
    payload +=
      '&o=' +
      encodeJSON(
        selected.map(({ flags, inherit, target, revision, linux }) => ({
          flags,
          inherit,
          target,
          revision,
          linux,
        })),
      );
  }
  if (flags) payload += '&flags=' + encodeURIComponent(flags);
  if (packages.length) payload += '&p=' + packages.join(',');
  if (Object.keys(locks).length) payload += '&r=' + encodeJSON(locks);
  url.hash = payload;
  if (url.href.length > linkLimit) throw Error('Project is too large for a share link.');
  return url.href;
}
