// Nim skips the initial BOM. Both editors keep it in the document.
function encode(text: string, firstLine: boolean) {
  const bom = firstLine && text.startsWith('\ufeff') ? 1 : 0;
  const bytes = new TextEncoder().encode(text.slice(bom));
  return { bom, bytes, ascii: bytes.length === text.length - bom };
}

// Nim reports one-based UTF-8 byte columns. Never clamp a broken location.
function validCoordinate(value: number) {
  return Number.isInteger(value) && value >= 1;
}

function byteIndex(bytes: Uint8Array, column: number, start = 0, next = bytes.length + 1) {
  const index = start + column - 1;
  if (index >= next || ((bytes[index] ?? 0) & 0xc0) === 0x80) return;
  return index;
}

export function utf16Column(text: string, column: number, firstLine = false) {
  if (!validCoordinate(column)) return;
  const { bom, bytes, ascii } = encode(text, firstLine);
  const index = byteIndex(bytes, column);
  if (index === undefined) return;
  if (ascii) return bom + index;
  return bom + new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, index)).length;
}

export function sourceOffsets(source: string) {
  const { bom, bytes, ascii } = encode(source, true);
  const starts = [0];
  for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) starts.push(i + 1);

  // ASCII byte and UTF-16 offsets already coincide. For other snapshots
  // count each leading byte once, with two code units for four-byte scalars.
  const offsets = ascii ? undefined : new Uint32Array(bytes.length + 1);
  if (offsets) {
    let ch = bom,
      i = 0;
    for (const byte of bytes) {
      offsets[i++] = ch;
      if ((byte & 0xc0) !== 0x80) ch += byte >= 0xf0 ? 2 : 1;
    }
    offsets[i] = ch;
  }

  return (line: number, column: number) => {
    if (!validCoordinate(line) || !validCoordinate(column)) return;
    const start = starts[line - 1];
    if (start === undefined) return;
    const index = byteIndex(bytes, column, start, starts[line]);
    if (index !== undefined) return offsets?.[index] ?? bom + index;
  };
}
