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
