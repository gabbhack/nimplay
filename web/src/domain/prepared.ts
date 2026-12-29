import { allowedHost } from './hosting.ts';
import { sha256 } from './digest.ts';
import type { CompilerSpec } from './compiler.ts';
import { record } from '../workers/requests.ts';
import { stableVersion } from '../infrastructure/catalog.ts';

export const maxWasmBytes = 16 * 1024 * 1024;
export const exampleId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const digest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

export function indexPin(
  origin: string,
  directory: string | null,
  sha256: string | null,
  length: string | null,
) {
  if (
    !directory ||
    !/^\/(?!\/)[^?#\\\s]*\/$|^\/$/.test(directory) ||
    !digest(sha256) ||
    !length ||
    !/^[1-9]\d*$/.test(length) ||
    Number(length) > 1024 * 1024
  )
    throw Error('Invalid example index configuration.');
  const url = new URL(directory, origin);
  if (!allowedHost(url) || url.origin !== origin || url.pathname !== directory)
    throw Error('Invalid example directory.');
  return { base: url.href, sha256, size: Number(length) };
}

interface Example {
  id: string;
  sourceSha256: string;
  nimVersion: string;
  toolchainSha256: string;
  profile: 'nim-wasi-v1';
  abi: 'wasi_snapshot_preview1';
  wasmSha256: string;
  wasmBytes: number;
}
function valid(value: unknown): value is Example {
  return (
    record(value) &&
    Object.keys(value).length === 8 &&
    typeof value.id === 'string' &&
    exampleId.test(value.id) &&
    digest(value.sourceSha256) &&
    typeof value.nimVersion === 'string' &&
    stableVersion.test(value.nimVersion) &&
    digest(value.toolchainSha256) &&
    value.profile === 'nim-wasi-v1' &&
    value.abi === 'wasi_snapshot_preview1' &&
    digest(value.wasmSha256) &&
    typeof value.wasmBytes === 'number' &&
    Number.isSafeInteger(value.wasmBytes) &&
    value.wasmBytes > 0 &&
    value.wasmBytes <= maxWasmBytes
  );
}

export function readIndex(value: unknown) {
  if (
    !record(value) ||
    Object.keys(value).length !== 2 ||
    value.schema !== 1 ||
    !Array.isArray(value.examples) ||
    !value.examples.length ||
    value.examples.length > 1000
  )
    throw Error('Invalid example index.');
  const entries = new Map<string, Example>();
  let previous = '';
  for (const entry of value.examples) {
    if (!valid(entry) || entry.id <= previous) throw Error('Invalid example index entry.');
    entries.set(entry.id, entry);
    previous = entry.id;
  }
  return entries;
}

export async function toolchainSha256(entry: CompilerSpec) {
  // Bump the generation revision when compiler-driving logic changes emitted bytes.
  const components = Object.entries(entry.files)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, file]) => [name, file.sha256]);
  const descriptor = [
    'nim-wasi-v1',
    1,
    entry.engine,
    entry.version,
    entry.bridgeVersion ?? null,
    entry.packageC ?? false,
    'main.nim',
    'wasm',
    '',
    components,
  ];
  return sha256(new TextEncoder().encode(JSON.stringify(descriptor)));
}
