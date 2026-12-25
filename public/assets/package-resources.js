// These paths are used verbatim in URLs, MEMFS, guest tar entries and C includes.
export const resourcePath = path => typeof path === 'string' &&
  /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.+ -]*(?:\/[\p{L}\p{N}_][\p{L}\p{N}\p{M}_.+ -]*)*$/u.test(path);

export function resourceKind(path) {
  if (path.endsWith('.nim')) return 'module';
  if (path.endsWith('.c')) return 'unit';
  if (/\.(h|inc)$/i.test(path)) return 'header';
  if (/\.(nim|nimble|nims|c)$/i.test(path)) return 'unsupported';
  return 'asset';
}
