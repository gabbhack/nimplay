// Nim reports one-based UTF-8 byte columns. Never clamp a broken location.
export function utf16Column(text: string, column: number, firstLine = false) {
  if (!Number.isInteger(column) || column < 1) return;
  // Nim skips the initial BOM. Both editors keep it in the document.
  const bom = firstLine && text.startsWith('\ufeff') ? 1 : 0;
  const bytes = new TextEncoder().encode(text.slice(bom));
  const offset = column - 1;
  if (offset > bytes.length || ((bytes[offset] ?? 0) & 0xc0) === 0x80) return;
  return bom + new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, offset)).length;
}

export function sourceOffsets(source: string) {
  const starts = [0];
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) starts.push(i + 1);
  return (line: number, column: number) => {
    const start = starts[line - 1];
    if (!Number.isInteger(line) || start === undefined) return;
    const next = starts[line];
    const text = source.slice(start, next === undefined ? undefined : next - 1);
    const ch = utf16Column(text, column, line === 1);
    if (ch !== undefined) return start + ch;
  };
}
