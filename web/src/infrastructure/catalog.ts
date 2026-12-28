import type { CompilerSpec, CompilerFile } from '../domain/compiler.ts';
import { denseArray, integer, optionalBoolean, record } from '../workers/requests.ts';

const name = (value: unknown): value is string => typeof value === 'string' && /^[\w-][\w.-]*$/.test(value);

function readFile(value: unknown): CompilerFile {
  if (!record(value)) throw Error('Invalid compiler file.');
  const { size, sha256, folder, layer } = value;
  if (
    !integer(size) ||
    size <= 0 ||
    size > 512 * 1024 * 1024 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    (folder !== undefined && !name(folder)) ||
    (layer !== undefined && layer !== 'core' && layer !== 'display' && layer !== 'audio' && layer !== 'smp')
  )
    throw Error('Invalid compiler file.');
  return { size, sha256, ...('folder' in value && { folder }), ...('layer' in value && { layer }) };
}

function readFiles(value: unknown) {
  if (!record(value)) throw Error('Invalid compiler files.');
  const files: Record<string, CompilerFile> = {};
  for (const [path, file] of Object.entries(value)) {
    if (!name(path)) throw Error('Invalid compiler file name.');
    const metadata = readFile(file);
    // Previous catalogs never exposed __proto__ as a downloadable file.
    if (path !== '__proto__') files[path] = metadata;
  }
  if (!Object.keys(files).length) throw Error('Invalid compiler files.');
  return files;
}

function readCompiler(value: unknown): CompilerSpec {
  if (!record(value)) throw Error('Invalid compiler catalog.');
  const { id, engine, version, revision, formats, files, linux, bridgeVersion, packageC } = value;
  if (
    !name(id) ||
    !name(version) ||
    (engine !== 'Nim' && engine !== 'Nimony') ||
    (revision !== undefined && (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision))) ||
    !denseArray(formats) ||
    !formats.every(name) ||
    (bridgeVersion !== undefined && (!integer(bridgeVersion) || bridgeVersion <= 0)) ||
    !optionalBoolean(packageC)
  )
    throw Error('Invalid compiler catalog.');
  return {
    id,
    engine,
    version,
    formats,
    files: readFiles(files),
    ...('revision' in value && { revision }),
    ...('linux' in value && { linux: linux === undefined ? undefined : readFiles(linux) }),
    ...('bridgeVersion' in value && { bridgeVersion }),
    ...('packageC' in value && { packageC }),
  };
}

export function readCatalog(value: unknown): readonly CompilerSpec[] {
  if (!denseArray(value) || !value.length) throw Error('Invalid compiler catalog.');
  const entries = value.map(readCompiler);
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
    throw Error('Duplicate compiler ID.');
  return entries;
}

export class IntegrityError extends Error {}
export const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

const sdkFiles = new Set([
  'nim.js',
  'nim.data',
  'nim.wasm',
  'wasi.js',
  'wasi_main.c',
  'clang.wasm.gz',
  'lld.wasm.gz',
  'sysroot.gz',
]);

export function readSdkCatalog(value: unknown) {
  try {
    const entries = readCatalog(value);
    for (const { id, version, engine, revision, formats, files, linux } of entries) {
      if (
        engine !== 'Nim' ||
        id !== version ||
        !stableVersion.test(version) ||
        revision ||
        linux ||
        formats.length ||
        Object.keys(files).length !== sdkFiles.size ||
        Object.entries(files).some(([path, file]) => !sdkFiles.has(path) || file.layer)
      )
        throw Error('Unexpected SDK compiler.');
    }
    return entries;
  } catch (cause) {
    throw new IntegrityError('Invalid SDK catalog.', { cause });
  }
}

const modulePath = /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.nim$/;
function indexEntry(value: unknown): value is [string, number, number] {
  return (
    denseArray(value) &&
    value.length === 3 &&
    typeof value[0] === 'string' &&
    modulePath.test(value[0]) &&
    integer(value[1]) &&
    integer(value[2])
  );
}

export function readStdlib(index: unknown, data: ArrayBuffer) {
  if (!denseArray(index) || !index.every(indexEntry)) throw Error('Invalid standard library index.');
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  for (const [name, start, end] of index) {
    if (files.has(name) || start < offset || end < start || end > data.byteLength) {
      throw Error('Invalid standard library offsets.');
    }
    files.set(name, new Uint8Array(data, start, end - start));
    offset = end;
  }
  if (!files.has('system.nim') || !files.has('pure/strutils.nim'))
    throw Error('Invalid standard library index.');
  return files;
}
