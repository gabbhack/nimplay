import { test } from 'node:test';
import assert from 'node:assert/strict';
import wabt from 'wabt';
import { validateWasm } from '../../web/src/domain/wasm-profile.ts';

const memory = '(memory (export "memory") 65 8192)';
const start = '(func $main (export "_start"))';
const program = memory + start;
const wasi = 'wasi_snapshot_preview1';

void test('nim-wasi-v1 permits the linker table and exact signatures from the Nim 2.4.4 stdin example', async () => {
  const tools = await wabt();
  function binary(wat: string) {
    const module = tools.parseWat('fixture.wat', '(module ' + wat + ')', { threads: true, memory64: true });
    try {
      const bytes = Uint8Array.from(module.toBinary({}).buffer);
      assert.ok(WebAssembly.validate(bytes), wat);
      return bytes;
    } finally {
      module.destroy();
    }
  }

  validateWasm(binary(program));
  validateWasm(
    binary(`
    (import "${wasi}" "args_get" (func (param i32 i32) (result i32)))
    (import "${wasi}" "args_sizes_get" (func (param i32 i32) (result i32)))
    (import "${wasi}" "fd_close" (func (param i32) (result i32)))
    (import "${wasi}" "fd_fdstat_get" (func (param i32 i32) (result i32)))
    (import "${wasi}" "fd_read" (func (param i32 i32 i32 i32) (result i32)))
    (import "${wasi}" "fd_seek" (func (param i32 i64 i32 i32) (result i32)))
    (import "${wasi}" "fd_write" (func (param i32 i32 i32 i32) (result i32)))
    (import "${wasi}" "proc_exit" (func (param i32)))
    (table 11 11 funcref) ${program}
  `),
  );

  for (const wat of [
    program + '(start $main)',
    memory + '(func (export "_start") (param i32))',
    memory + '(func (export "_start") (result i32) i32.const 0)',
    memory + '(func (export "main"))',
    '(memory 1 2)' + start,
    '(memory (export "memory") 1)' + start,
    '(memory (export "memory") 1 8193)' + start,
    '(memory (export "memory") 1 2 shared)' + start,
    '(memory (export "memory") i64 1 2)' + start,
    '(memory 1 2)' + program,
    '(table 1 funcref)' + program,
    '(table 1 2 externref)' + program,
    '(import "env" "memory" (memory 1 2)) (export "memory" (memory 0))' + start,
    '(import "env" "proc_exit" (func (param i32)))' + program,
    '(import "wasi_snapshot_preview1" "proc_exit" (func))' + program,
    '(import "wasi_snapshot_preview1" "proc_exit" (func (param i32)))'.repeat(2) + program,
    '(import "wasi_snapshot_preview1" "\\ef\\bb\\bfproc_exit" (func (param i32)))' + program,
    '(import "wasi_snapshot_preview1" "fd_seek" (func (param i32 i32 i32 i32) (result i32)))' + program,
    '(import "wasi_snapshot_preview1" "clock_time_get" (func (param i32 i64 i32) (result i32)))' + program,
    '(import "wasi_snapshot_preview1" "random_get" (func (param i32 i32) (result i32)))' + program,
    '(import "wasi_snapshot_preview1" "fd_read" (global i32))' + program,
  ]) {
    const bytes = binary(wat);
    assert.throws(() => validateWasm(bytes), /nim-wasi-v1/, wat);
  }
});

void test('nim-wasi-v1 rejects malformed section bounds, counts, type indices and unsigned LEB128', () => {
  const header = [0, 97, 115, 109, 1, 0, 0, 0];
  const type = [1, 4, 1, 96, 0, 0];
  const functions = [3, 2, 1, 0];
  const memorySection = [5, 4, 1, 1, 1, 2];
  const exports = [7, 19, 2, 6, ...Buffer.from('memory'), 2, 0, 6, ...Buffer.from('_start'), 0, 0];
  const declarations = [...type, ...functions, ...memorySection, ...exports];
  const code = [10, 4, 1, 2, 0, 11];
  validateWasm(Uint8Array.from([...header, ...declarations, ...code]));
  for (const sections of [
    [1],
    [1, 128, 128, 128, 128, 16],
    [1, 5, 1, 96, 0, 0],
    [1, 1, 1],
    [...type, ...declarations, ...code],
    [...type, 3, 2, 1, 1, ...memorySection, ...exports, ...code],
    declarations,
    [...declarations, 10, 1, 0],
  ]) {
    assert.throws(() => validateWasm(Uint8Array.from([...header, ...sections])), /nim-wasi-v1/);
  }
});
