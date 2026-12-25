import { readProject } from './project.js';
import { normalizeFlags } from './flags.js';
import { validateLocks, packageLimit } from './package-manager.js?v=10';
import { validateInputs } from './runtime.js?v=2';
import { packageRef } from './package-files.js?v=1';

const linkLimit = 1900000;
const payloadLimit = 8 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

function bytes(value) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function encode(data) {
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_');
}

const encodeJSON = value => encode(encoder.encode(JSON.stringify(value)));
const decodeJSON = value => JSON.parse(decoder.decode(bytes(value)));

// Directory imports, saved projects and share links must pass the same checks
// before any open document, compiler selection or dependency is replaced.
export function validateState({ source, modules, selected, flags, packages, locks = {}, inputs }) {
  const files = readProject(source, modules);
  validateLocks(locks);
  if (!Array.isArray(packages) || packages.length > packageLimit) throw Error('Invalid package selection.');
  const refs = new Map();
  for (const spec of packages) {
    if (typeof spec !== 'string') throw Error('Invalid package selection.');
    const [name, ref, extra] = spec.split('@', 3);
    if (!/^\w[\w.-]{0,127}$/.test(name) || extra !== undefined) throw Error('Invalid package selection.');
    if (ref !== undefined && (ref.length > 128 || !packageRef.test(ref))) throw Error('Invalid package version.');
    if (ref && Object.hasOwn(locks, name)) {
      const pin = locks[name];
      if (pin.startsWith('cdn-') || (pin.startsWith('tag-') && !pin.startsWith(`tag-${ref}:`))) {
        throw Error('A Git ref cannot use a different jsDelivr pin.');
      }
    }
    if (refs.has(name) && refs.get(name) !== ref) throw Error('Conflicting package versions.');
    refs.set(name, ref);
  }
  if (typeof flags !== 'string' || !Array.isArray(selected) || selected.length > 6) throw Error('Invalid configuration.');
  flags = normalizeFlags(flags);
  selected = selected.map(({ id, format = 'run', flags: local = '', inherit = true, target = '', revision, linux }) => {
    if (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id) || typeof format !== 'string' ||
        !/^[a-z]{1,20}$/.test(format) || typeof local !== 'string' || typeof inherit !== 'boolean' ||
        (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision))) ||
        typeof target !== 'string' || target.length > 128) throw Error('Invalid pane configuration.');
    local = normalizeFlags(local);
    if (inherit && flags && local) normalizeFlags(flags + ' ' + local);
    if (linux !== undefined) {
      if (!linux || !['single', 'threads', 'smp'].includes(linux.mode) ||
          typeof linux.display !== 'boolean' || typeof linux.audio !== 'boolean') {
        throw Error('Invalid Linux runtime options.');
      }
      linux = { mode: linux.mode, display: linux.display, audio: linux.audio };
    }
    return { id, format, flags: local, inherit, target, revision, linux };
  });
  return { files, selected, packages, flags, locks, inputs: validateInputs(inputs) };
}

async function unpack(value) {
  const stream = new Blob([bytes(value)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader(), chunks = [];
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

export async function readLink(hash, fallback) {
  if (hash.length > linkLimit) throw Error('Share link is too large.');
  const params = new URLSearchParams(hash.slice(1));
  // Pins belong to the shared selection, never to the recipient's local packages.
  if (params.getAll('p').length > 1 || params.getAll('r').length > 1 || (params.has('r') && !params.has('p'))) {
    throw Error('Invalid package selection.');
  }
  if (params.has('z') && ['b', 'files', 'i'].some(key => params.has(key))) throw Error('Conflicting project data.');
  const payload = params.has('z') ? await unpack(params.get('z')) : {
    source: params.has('b') ? decoder.decode(bytes(params.get('b'))) : fallback,
    modules: params.has('files') ? decodeJSON(params.get('files')) : [],
    inputs: params.has('i') ? decodeJSON(params.get('i')) : [],
  };
  const formats = (params.get('f') || '').split(',');
  const options = params.has('o') ? decodeJSON(params.get('o')) : [];
  if (!Array.isArray(options) || options.length > 6) throw Error('Invalid pane options.');
  const ids = params.get('v') ? params.get('v').split(',') : [];
  const selected = ids.map((id, i) => ({ ...options[i], id, format: formats[i] || 'run' }));
  const state = validateState({
    ...payload, selected, flags: params.get('flags') || '',
    packages: params.has('p') ? params.get('p').split(',', packageLimit + 1) : [],
    locks: params.has('r') ? decodeJSON(params.get('r')) : {},
  });
  if (!params.has('b') && !params.has('z') && !params.has('p')) state.packages = null;
  return state;
}

export async function shareURL({ source, modules, selected, flags, packages, locks, inputs }) {
  const url = new URL(location.pathname, location.origin);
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
  const formats = selected.map(p => p.format);
  if (selected.length) payload += '&v=' + selected.map(p => p.id).join(',');
  if (formats.some(f => f !== 'run')) payload += '&f=' + formats.join(',');
  if (selected.some(p => p.flags || p.inherit === false || p.target || p.revision || p.linux)) {
    payload += '&o=' + encodeJSON(selected.map(({ flags, inherit, target, revision, linux }) => ({ flags, inherit, target, revision, linux })));
  }
  if (flags) payload += '&flags=' + encodeURIComponent(flags);
  if (packages.length) payload += '&p=' + packages.join(',');
  if (Object.keys(locks).length) payload += '&r=' + encodeJSON(locks);
  url.hash = payload;
  if (url.href.length > linkLimit) throw Error('Project is too large for a share link.');
  return url.href;
}
