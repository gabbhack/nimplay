type Write = (bytes: Uint8Array) => void;

export function prepare(
  module: WebAssembly.Module,
  stdout: Write,
  stderr: Write,
  input: Uint8Array,
): Promise<() => number>;
