import { maxWasmBytes } from './prepared.ts';

const wasi = new Map([
  ['args_get', '(i32,i32)->i32'],
  ['args_sizes_get', '(i32,i32)->i32'],
  ['fd_close', '(i32)->i32'],
  ['fd_fdstat_get', '(i32,i32)->i32'],
  ['fd_read', '(i32,i32,i32,i32)->i32'],
  ['fd_seek', '(i32,i64,i32,i32)->i32'],
  ['fd_write', '(i32,i32,i32,i32)->i32'],
  ['proc_exit', '(i32)->'],
]);

function check(ok: boolean): asserts ok {
  if (!ok) throw Error('Unsupported nim-wasi-v1 binary.');
}

// Call after WebAssembly.compile on these same bytes, before instantiation.
// The engine validates instructions and sections. Module.imports omits limits and signatures.
export function validateWasm(bytes: Uint8Array): void {
  let offset = 0;
  let end = bytes.length;
  function byte() {
    const value = bytes[offset++];
    check(value !== undefined && offset <= end);
    return value;
  }
  function u32() {
    let n = 0;
    for (let shift = 0; ; shift += 7) {
      const b = byte();
      check(shift < 28 || b < 16);
      n += (b & 127) * 2 ** shift;
      if (b < 128) return n;
    }
  }
  function count() {
    const n = u32();
    check(n <= end - offset);
    return n;
  }
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  function name() {
    const length = count();
    const start = offset;
    offset += length;
    return utf8.decode(bytes.subarray(start, offset));
  }
  function values() {
    const list = [];
    for (let i = count(); i; i--) {
      const type = ['i32', 'i64', 'f32', 'f64'][0x7f - byte()];
      check(type !== undefined);
      list.push(type);
    }
    return list.join(',');
  }
  function limits() {
    // Only 32-bit unshared limits with an explicit maximum.
    check(byte() === 1);
    const min = u32(),
      max = u32();
    check(min <= max);
    return max;
  }
  const types: string[] = [];
  function signature() {
    const type = types[u32()];
    check(type !== undefined);
    return type;
  }
  const imports = new Set<string>();
  const functions: string[] = [];
  let memory = false,
    start = false,
    code = false;
  check(bytes.length <= maxWasmBytes);
  for (const b of [0, 97, 115, 109, 1, 0, 0, 0]) check(byte() === b);
  // Section 12 (data count) precedes code. Start and tag sections are never permitted.
  const order = [1, 2, 3, 4, 5, 6, 7, 9, 12, 10, 11];
  let previous = -1;
  while (offset < bytes.length) {
    const id = byte();
    const size = count();
    end = offset + size;
    if (id !== 0) {
      const rank = order.indexOf(id);
      check(rank > previous);
      previous = rank;
    }
    switch (id) {
      case 1:
        for (let i = count(); i; i--) {
          check(byte() === 0x60);
          types.push('(' + values() + ')->' + values());
        }
        break;
      case 2:
        for (let i = count(); i; i--) {
          check(name() === 'wasi_snapshot_preview1');
          const field = name();
          check(!imports.has(field) && byte() === 0 && wasi.get(field) === signature());
          imports.add(field);
        }
        break;
      case 3:
        for (let i = count(); i; i--) functions.push(signature());
        break;
      case 4:
        check(count() === 1 && byte() === 0x70);
        limits();
        break;
      case 5:
        check(count() === 1 && limits() <= 8192);
        memory = true;
        break;
      case 7:
        check(count() === 2);
        for (let i = 0; i < 2; i++) {
          const field = name(),
            kind = byte(),
            index = u32();
          if (field === 'memory') check(kind === 2 && index === 0 && memory);
          else {
            check(field === '_start' && !start && kind === 0 && functions[index - imports.size] === '()->');
            start = true;
          }
        }
        break;
      case 10:
        check(count() === functions.length);
        code = true;
        offset = end;
        break;
      default:
        offset = end;
    }
    check(offset === end);
    end = bytes.length;
  }
  check(start && code);
}
