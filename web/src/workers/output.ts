const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
export const maxBytes = 256 * 1024;
export const limitMessage = 'Output limit reached (256 KiB)';
export let bytesWritten = 0;

export function account(bytes: number) {
  bytesWritten += bytes;
  if (bytesWritten > maxBytes) throw Error(limitMessage);
}

// Decode each stream once. A UTF-8 sequence can span multiple writes, even
// when the program writes to the other descriptor between them.
export function stream() {
  const data = new Uint8Array(maxBytes);
  let length = 0;
  return {
    put: (byte: number) => {
      account(1);
      data[length++] = byte;
    },
    write: (bytes: Uint8Array) => {
      account(bytes.byteLength);
      data.set(bytes, length);
      length += bytes.byteLength;
    },
    text: () => decoder.decode(data.subarray(0, length)),
    preview: () => preview(data.subarray(0, length)),
  };
}
// NIF and stdout can contain arbitrary bytes. Replacement characters would
// make different byte streams look identical to a comparison.
export function preview(bytes: Uint8Array) {
  try {
    const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    return { output: strict.decode(bytes) };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  // Escape backslashes too so literal escape sequences stay distinguishable.
  const escapes = Array.from({ length: 256 }, (_, byte) => {
    const char = String.fromCharCode(byte);
    if (char === '\\') return '\\\\';
    return /[\t\n -~]/.test(char) ? char : '\\x' + byte.toString(16).toUpperCase().padStart(2, '0');
  });
  let output = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    output += Array.from(bytes.subarray(i, i + 8192), (byte) => escapes[byte]).join('');
  }
  return { output, escaped: true };
}
