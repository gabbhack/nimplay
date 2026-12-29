// Nim reports one-based UTF-8 byte columns. Never clamp a broken location.
export function utf16Column(text: string, column: number) {
  if (!Number.isInteger(column) || column < 1) return;
  const bytes = new TextEncoder().encode(text);
  const offset = column - 1;
  if (offset > bytes.length || ((bytes[offset] ?? 0) & 0xc0) === 0x80) return;
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, offset)).length;
}

export function sourceOffset(source: string, line: number, column: number) {
  if (!Number.isInteger(line) || line < 1) return;
  let start = 0;
  for (let i = 1; i < line; i++) {
    start = source.indexOf('\n', start) + 1;
    if (!start) return;
  }
  const end = source.indexOf('\n', start);
  const ch = utf16Column(source.slice(start, end < 0 ? undefined : end), column);
  if (ch !== undefined) return start + ch;
}
