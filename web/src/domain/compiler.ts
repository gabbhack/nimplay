export interface CompilerFile {
  readonly size: number;
  readonly sha256: string;
  readonly folder?: string | undefined;
  readonly layer?: 'core' | 'display' | 'audio' | 'smp' | undefined;
}

export interface CompilerSpec {
  readonly id: string;
  readonly engine: 'Nim' | 'Nimony';
  readonly version: string;
  readonly revision?: string | undefined;
  readonly formats: readonly string[];
  readonly files: Readonly<Record<string, CompilerFile>>;
  readonly linux?: Readonly<Record<string, CompilerFile>> | undefined;
  readonly bridgeVersion?: number | undefined;
  readonly packageC?: boolean | undefined;
}

export function readLibrary(bytes: Uint8Array, decoder: TextDecoder): [string, Uint8Array][] {
  const header = bytes.indexOf(10);
  const sizes: unknown = JSON.parse(decoder.decode(bytes.subarray(0, header)));
  if (header < 0 || !sizes || typeof sizes !== 'object' || Array.isArray(sizes))
    throw Error('Invalid library header.');
  let offset = header + 1;
  return Object.entries(sizes).map(([name, size]) => {
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > bytes.length - offset) {
      throw Error('Invalid library file size.');
    }
    const data = bytes.subarray(offset, offset + size);
    offset += size;
    return [name, data];
  });
}
