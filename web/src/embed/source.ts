import { loneSurrogate } from '../domain/fragment.ts';
import { sourceLimit } from '../sdk/contract.ts';

export function normalizeSource(text: string): string {
  const source = text.replace(/\r\n?/g, '\n');
  if (source.includes('\0') || loneSurrogate.test(source)) throw Error('NUL or invalid Unicode in source.');
  if (source.length > sourceLimit || new TextEncoder().encode(source).length > sourceLimit)
    throw Error('Source exceeds the 1 MiB UTF-8 limit.');
  return source;
}
