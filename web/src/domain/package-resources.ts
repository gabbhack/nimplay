import { packageKey } from './packages.ts';

// These paths are used verbatim in URLs, MEMFS, guest tar entries and C includes.
export const resourcePath = (path: unknown): path is string =>
  typeof path === 'string' &&
  /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.+ -]*(?:\/[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.+ -]*)*$/u.test(path);

const utf8 = new TextEncoder();
export function resourceKind(path: string, name: string) {
  if (path.endsWith('.nim')) return 'module';
  if (path.endsWith('.c') || /\.(h|inc)$/i.test(path)) {
    // BusyBox tar needs room for a trailing NUL in addition to the name.
    const mounted = `packages/${name}/${path}`;
    if (
      utf8.encode(mounted).length > 4094 ||
      mounted.split('/').some((part) => utf8.encode(part).length > 255)
    )
      return 'overlong';
    return path.endsWith('.c') ? 'unit' : 'header';
  }
  if (/\.(nim|nimble|nims|c)$/i.test(path)) return 'unsupported';
  return 'asset';
}

export interface Metadata {
  path: string;
  size?: number | undefined;
  hash?: string | undefined;
}
// Use a small set of common source/asset extensions by default. Explicit
// installExt entries can bring additional data, never build scripts to run.
const defaults = [
  'h',
  'c',
  'inc',
  'ttf',
  'otf',
  'z',
  'bin',
  'dat',
  'png',
  'jpg',
  'jpeg',
  'svg',
  'txt',
  'json',
];
export const nimFile = (path: string) => /\.nim(?:ble)?$/.test(path);

export function manifestFile(paths: Metadata[], prefix: string, name: string) {
  const manifests = paths.filter(
    (f) => f.path.endsWith('.nimble') && !f.path.slice(prefix.length).includes('/'),
  );
  const spec =
    manifests.find((f) => packageKey(f.path) === packageKey(`${prefix}${name}.nimble`)) || manifests[0];
  if (spec && spec.size !== undefined && spec.size > 128 * 1024) throw Error('Nimble file too large.');
  return spec;
}

export function sourceFiles(
  entries: Metadata[],
  paths: Metadata[],
  prefix: string,
  name: string,
  dir?: string,
  extensions?: string[],
) {
  const skipped: string[] = [];
  function skip(path: string, reason: string) {
    if (skipped.length < 3) skipped.push(`Skipped ${path.slice(0, 100)}: ${reason}`);
    return false;
  }
  const modules = paths.filter((f) => f.path.endsWith('.nim'));
  const hasRoot = modules.some((f) => packageKey(f.path) === packageKey(`${prefix}${name}.nim`));
  const useSrc = !hasRoot && modules.some((f) => f.path.startsWith(prefix + 'src/'));
  if (dir?.startsWith('/')) throw Error('Unsupported srcDir.');
  const src = dir == null ? (useSrc ? 'src' : '') : dir.replace(/^\.(?:\/|$)/, '').replace(/\/$/, '');
  if (src && !resourcePath(src)) throw Error('Unsupported srcDir.');
  const root = prefix + (src ? src + '/' : '');
  const allowed = new Set(extensions ?? defaults);
  const inSource = (path: string) =>
    path.startsWith(root) &&
    (src || !/^(?:tests?|examples?|docs?|benchmarks?|tools)\//i.test(path.slice(root.length)));
  const extension = (path: string) => path.match(/\.([\w+-]+)$/)?.[1]?.toLowerCase() || '';
  const files = paths.filter(({ path }) => {
    if (!inSource(path)) return false;
    const kind = resourceKind(path.slice(root.length), name);
    if (kind === 'module') return true;
    const ext = extension(path);
    if (!allowed.has(ext)) return false;
    if (kind === 'overlong') return skip(path, 'C path exceeds 4094 bytes or a component exceeds 255 bytes');
    return (
      kind !== 'unsupported' || skip(path, ext === 'c' ? 'only lowercase .c is C' : 'unsupported extension')
    );
  });
  if (paths.length !== entries.length) {
    for (const { path } of entries) {
      if (inSource(path) && allowed.has(extension(path)) && !resourcePath(path))
        skip(path, 'unsupported path');
    }
  }
  if (!files.some((f) => f.path.endsWith('.nim'))) throw Error('No Nim sources found.');
  let size = 0;
  for (const file of files) {
    if (file.size === undefined || !Number.isSafeInteger(file.size) || file.size < 0)
      throw Error('Invalid package file size.');
    size += file.size;
  }
  return { files, size, root, skipped };
}
