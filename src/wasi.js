// Bundled with the verified Nim toolchain, not loaded by Nimony or the editor.
import { WASI, OpenFile, File, PreopenDirectory, Directory, ConsoleStdout } from '@bjorn3/browser_wasi_shim';

// Only the build tools get the in-memory sysroot. Each program gets fresh
// stdin and no preopened directories or environment variables.
async function instantiate(module, args, out, err, root, input = []) {
  const fds = [
    new OpenFile(new File(input, { readonly: true })),
    new ConsoleStdout(out),
    new ConsoleStdout(err),
  ];
  if (root) fds.push(new PreopenDirectory('/', root));
  const wasi = new WASI(args, [], fds, { debug: false });
  const imports = root
    ? wasi.wasiImport
    : Object.fromEntries(WebAssembly.Module.imports(module).map(({ name }) => [name, wasi.wasiImport[name]]));
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: imports });
  return () => wasi.start(instance);
}

export async function build(clang, lld, library, sources, log, opt) {
  const root = new Map();
  for (const [path, data] of library) {
    const parts = path.split('/');
    const file = parts.pop();
    let dir = root;
    for (const part of parts) {
      if (!dir.has(part)) dir.set(part, new Directory(new Map()));
      dir = dir.get(part).contents;
    }
    dir.set(file, new File(data));
  }
  async function tool(module, ...args) {
    const start = await instantiate(module, args, log, log, root);
    const code = start();
    if (code) throw Error(`${args[0]} exited with code ${code}`);
  }

  const optimization = opt === 'speed' ? '-O3' : opt === 'size' ? '-Os' : '-O0';
  const objects = [];
  for (const data of sources) {
    // Never pass paths or flags from the user (or a Nim pragma) to a tool.
    const base = `unit${objects.length}`;
    root.set(base + '.c', new File(data));
    await tool(
      clang,
      'clang',
      '-cc1',
      '-triple',
      'wasm32-wasi',
      '-emit-obj',
      optimization,
      // Nim uses -fno-strict-aliasing: differently typed pointers can alias.
      '-relaxed-aliasing',
      '-disable-free',
      '-fgnuc-version=4.2.1',
      '-isysroot',
      '/',
      '-resource-dir',
      '/lib/clang/22',
      '-internal-isystem',
      '/lib/clang/22/include',
      '-internal-isystem',
      '/include/wasm32-wasi',
      // Nim 1.6 uses these even with --threads:off. WASI libc is single-threaded.
      '-Dflockfile(f)=((void)0)',
      '-Dfunlockfile(f)=((void)0)',
      '-w',
      '-ferror-limit',
      '3',
      '-o',
      base + '.o',
      base + '.c',
    );
    objects.push(base + '.o');
  }
  await tool(
    lld,
    'wasm-ld',
    '--gc-sections',
    '-z',
    'stack-size=4194304',
    '--max-memory=536870912',
    '-Llib/wasm32-wasi',
    'lib/wasm32-wasi/crt1.o',
    ...objects,
    '-lc',
    '-lm',
    '-Llib/clang/22/lib/wasi',
    '-lclang_rt.builtins-wasm32',
    '-o',
    'main.wasm',
  );
  return root.get('main.wasm').data;
}

export function prepare(program, out, err, input) {
  return instantiate(program, ['main'], out, err, null, input);
}

export async function run(program, out, err, input) {
  const start = await prepare(program, out, err, input);
  return start();
}
