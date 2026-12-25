import { maxCases, maxFiles, type Pane, type ProjectState } from '../domain/project.ts';
import { packageLimit } from '../domain/selection.ts';
import encoded from './share-v1.json' with { type: 'json' };

// These bytes, bit positions and table indices are permanent for #c=1.
// The dictionary was trained on the Nim 2.4.4 standard library (MIT).
const dictionary = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
const formats = [
  'run',
  'c',
  'cpp',
  'nif',
  'js',
  'check',
  'macro',
  'arc',
  'ast',
  'typed',
  'wasm',
  'wat',
  'llvm',
];
const modes = ['single', 'threads', 'smp'] as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function requireValid(value: unknown): asserts value {
  if (!value) throw Error('Invalid compressed project.');
}

// Unsigned base-128 lengths, with no more than four bytes per value.
function uint(value: number) {
  const result = [];
  while (value >= 128) {
    result.push((value & 127) | 128);
    value >>>= 7;
  }
  return Uint8Array.from([...result, value]);
}

function reader(bytes: Uint8Array) {
  let offset = 0;
  function byte() {
    const value = bytes[offset++];
    requireValid(value !== undefined);
    return value;
  }
  function count(max = bytes.length) {
    let n = 0;
    for (let shift = 0; shift <= 21; shift += 7) {
      const b = byte();
      n |= (b & 127) << shift;
      if (b < 128) {
        requireValid(n <= max && (!shift || b));
        return n;
      }
    }
    throw Error('Invalid length.');
  }
  function take(n = bytes.length - offset) {
    requireValid(n >= 0 && n <= bytes.length - offset);
    offset += n;
    return bytes.subarray(offset - n, offset);
  }
  const text = (size = count()) => decoder.decode(take(size));
  const sha = () => Array.from(take(20), (b) => b.toString(16).padStart(2, '0')).join('');
  return { byte, count, take, text, sha };
}

function serialize({ source, modules, selected, inputs, flags, packages, locks }: ProjectState) {
  const parts: Uint8Array[] = [];
  function text(value: string, extra = 0) {
    const bytes = encoder.encode(value);
    parts.push(uint(bytes.length + extra), bytes);
  }
  function sha(value: string) {
    requireValid(/^[0-9a-f]{40}$/.test(value));
    parts.push(Uint8Array.from({ length: 20 }, (_, i) => parseInt(value.slice(2 * i, 2 * i + 2), 16)));
  }
  const pins = Object.entries(locks);
  // Three low bits count panes. The remaining bits mark nonempty sections.
  parts.push(
    Uint8Array.of(
      selected.length |
        (modules.length ? 8 : 0) |
        (inputs.length ? 16 : 0) |
        (flags ? 32 : 0) |
        (packages.length ? 64 : 0) |
        (pins.length ? 128 : 0),
    ),
  );
  for (const pane of selected) {
    const version = /^(nimony-)?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(pane.id);
    const format = formats.indexOf(pane.format);
    parts.push(
      Uint8Array.of(
        (pane.flags ? 1 : 0) |
          (pane.inherit === false ? 2 : 0) |
          (pane.target ? 4 : 0) |
          (pane.revision ? 8 : 0) |
          (pane.linux ? 16 : 0) |
          (format ? 32 : 0) |
          (version ? (version[1] ? 192 : 64) : 0),
      ),
    );
    if (version) parts.push(...version.slice(2).map((n) => uint(Number(n))));
    else text(pane.id);
    if (format) {
      parts.push(Uint8Array.of(Math.max(0, format)));
      if (format < 0) text(pane.format);
    }
    if (pane.flags) text(pane.flags);
    if (pane.target) text(pane.target);
    if (pane.revision) sha(pane.revision);
    if (pane.linux) {
      const { mode, display, audio } = pane.linux;
      parts.push(Uint8Array.of(modes.indexOf(mode) | (display ? 4 : 0) | (audio ? 8 : 0)));
    }
  }
  if (modules.length) parts.push(uint(modules.length));
  for (const [path, body] of modules) {
    text(path);
    text(body);
  }
  if (inputs.length) parts.push(uint(inputs.length));
  for (const item of inputs) {
    text(item.input);
    // Zero denotes plain stdin. One denotes an expected empty string.
    if (item.expected === undefined) parts.push(uint(0));
    else text(item.expected, 1);
  }
  if (flags) text(flags);
  if (packages.length) parts.push(uint(packages.length));
  for (const spec of packages) text(spec);
  if (pins.length) parts.push(uint(pins.length));
  for (const [name, pin] of pins) {
    text(name);
    if (/^[0-9a-f]{40}$/.test(pin)) {
      parts.push(uint(0));
      sha(pin);
    } else text(pin);
  }
  // The main file fills the remainder, including a possible UTF-8 BOM.
  parts.push(encoder.encode(source));
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function deserialize(bytes: Uint8Array): ProjectState {
  const { byte, count, take, text, sha } = reader(bytes);
  const fields = byte();
  const selected: Pane[] = [];
  requireValid((fields & 7) <= 6);
  for (let i = 0; i < (fields & 7); i++) {
    const mask = byte();
    requireValid((mask & 192) !== 128);
    const id =
      mask & 64
        ? (mask & 128 ? 'nimony-' : '') + [count(999999), count(999999), count(999999)].join('.')
        : text();
    const code = mask & 32 ? byte() : 0;
    const format = mask & 32 && !code ? text() : formats[code];
    requireValid(format);
    const pane: Pane = { id, format, inherit: !(mask & 2) };
    if (mask & 1) pane.flags = text();
    if (mask & 4) pane.target = text();
    if (mask & 8) pane.revision = sha();
    if (mask & 16) {
      const options = byte(),
        mode = modes[options & 3];
      requireValid(options < 16 && mode);
      pane.linux = { mode, display: !!(options & 4), audio: !!(options & 8) };
    }
    selected.push(pane);
  }
  const modules: ProjectState['modules'] = [];
  if (fields & 8) for (let n = count(maxFiles - 1); n; n--) modules.push([text(), text()]);
  const inputs: ProjectState['inputs'] = [];
  if (fields & 16)
    for (let n = count(maxCases); n; n--) {
      const input = text(),
        size = count();
      inputs.push(size ? { input, expected: text(size - 1) } : { input });
    }
  const flags = fields & 32 ? text() : '';
  const packages: string[] = [];
  if (fields & 64) for (let n = count(packageLimit); n; n--) packages.push(text());
  const pins = new Map<string, string>();
  if (fields & 128) {
    requireValid(packages.length);
    for (let n = count(packageLimit); n; n--) {
      const name = text(),
        size = count();
      requireValid(!pins.has(name));
      pins.set(name, size ? text(size) : sha());
    }
  }
  return {
    source: decoder.decode(take()),
    selected,
    modules,
    inputs,
    flags,
    packages,
    locks: Object.fromEntries(pins),
  };
}

// Raw DEFLATE has no checksum. Cover both the frame and the decoded bytes.
const crcTable = Uint32Array.from({ length: 256 }, (_, c) => {
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function checksum(frame: Uint8Array, data: Uint8Array) {
  let crc = -1;
  for (const bytes of [frame, data])
    for (const b of bytes) crc = (crcTable[(crc ^ b) & 255] ?? 0) ^ (crc >>> 8);
  return ~crc >>> 0;
}

type Codec = typeof import('fflate');

function deflate(data: Uint8Array, tools: Codec, signal?: AbortSignal) {
  const options = { dictionary, level: 9 } as const;
  // Avoid starting a worker for small snippets. Keep data for the frame checksum.
  if (data.length < 128 * 1024) return tools.deflateSync(data, options);
  return new Promise<Uint8Array>((resolve, reject) => {
    const terminate = tools.deflate(data, options, (error, compressed) => {
      cleanup();
      if (error) reject(error);
      else resolve(compressed);
    });
    // A worker blocked before it starts may never call fflate's message handler.
    const timer = setTimeout(() => stop(Error('Share compression timed out.')), 10000);
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    function stop(error: Error) {
      cleanup();
      terminate();
      reject(error);
    }
    function abort() {
      stop(signal?.reason instanceof Error ? signal.reason : Error('Aborted'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function compress(state: ProjectState, tools: Codec, limit: number, signal?: AbortSignal) {
  const data = serialize(state);
  // The legacy formats carry settings outside their size-limited payload.
  if (data.length > limit) return;
  const size = uint(data.length);
  const compressed = await deflate(data, tools, signal);
  const result = new Uint8Array(4 + size.length + compressed.length);
  result.set(size, 4);
  result.set(compressed, 4 + size.length);
  new DataView(result.buffer).setUint32(0, checksum(result.subarray(4), data), true);
  return result;
}

export function decompress(value: Uint8Array, tools: Codec, limit: number) {
  const frame = reader(value);
  const expected = frame.take(4);
  const length = frame.count(limit);
  requireValid(length);
  // fflate truncates at out.length. One extra byte detects excess output.
  const data = tools.inflateSync(frame.take(), { dictionary, out: new Uint8Array(length + 1) });
  requireValid(
    data.length === length &&
      checksum(value.subarray(4), data) ===
        new DataView(expected.buffer, expected.byteOffset, 4).getUint32(0, true),
  );
  return deserialize(data);
}
