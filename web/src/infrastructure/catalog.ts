import * as Schema from 'effect/Schema';
import type { CompilerSpec } from '../domain/compiler.ts';

const name = Schema.String.pipe(Schema.pattern(/^[\w-][\w.-]*$/));
const file = Schema.Struct({
  size: Schema.Number.pipe(Schema.int(), Schema.positive(), Schema.lessThanOrEqualTo(512 * 1024 * 1024)),
  sha256: Schema.String.pipe(Schema.pattern(/^[a-f0-9]{64}$/)),
  folder: Schema.optional(name),
  layer: Schema.optional(Schema.Literal('core', 'display', 'audio', 'smp')),
});
const files = Schema.Record({ key: Schema.String, value: file }).pipe(
  Schema.filter((entries) => Object.keys(entries).length > 0 && Object.keys(entries).every(Schema.is(name))),
);
const catalog = Schema.NonEmptyArray(
  Schema.Struct({
    id: name,
    engine: Schema.Literal('Nim', 'Nimony'),
    version: name,
    revision: Schema.optional(Schema.String.pipe(Schema.pattern(/^[a-f0-9]{40}$/))),
    formats: Schema.Array(name),
    files,
    linux: Schema.optional(files),
    bridgeVersion: Schema.optional(Schema.Number.pipe(Schema.int(), Schema.positive())),
    packageC: Schema.optional(Schema.Boolean),
  }),
);

export function readCatalog(value: unknown): readonly CompilerSpec[] {
  const entries = Schema.decodeUnknownSync(catalog)(value);
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length)
    throw Error('Duplicate compiler ID.');
  return entries;
}

const modulePath = Schema.String.pipe(Schema.pattern(/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.nim$/));
const isIndex = Schema.is(Schema.Array(Schema.Tuple(modulePath, Schema.Int, Schema.Int)));

export function readStdlib(index: unknown, data: ArrayBuffer) {
  if (!isIndex(index)) throw Error('Invalid standard library index.');
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  for (const [name, start, end] of index) {
    if (files.has(name) || start < offset || end < start || end > data.byteLength) {
      throw Error('Invalid standard library offsets.');
    }
    files.set(name, new Uint8Array(data, start, end - start));
    offset = end;
  }
  if (!files.has('system.nim') || !files.has('pure/strutils.nim'))
    throw Error('Invalid standard library index.');
  return files;
}
