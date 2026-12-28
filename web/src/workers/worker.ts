import { readLibrary } from '../domain/compiler.ts';
import { resourcePath, resourceKind } from '../domain/package-resources.ts';
import { ansiColor, protocol, type RunInput } from './protocol.ts';
import { isJob, isSdkJob, readNimonyRequest, record, type Job } from './requests.ts';
import type { WorkerReply, WorkerResult } from '../infrastructure/worker-replies.ts';
import type { ToolFS, NimSources, Execute } from './toolchain.d.ts';

type Files = Job['files'];
type Options = Job['options'];
type NimBuild = NimSources & { hasPackageCList: boolean };
type Bytes = Uint8Array<ArrayBuffer>;
type Output = Pick<WorkerResult, 'output' | 'escaped' | 'nif'>;

function reply(message: WorkerReply) {
  postMessage(message);
}

function component(files: Files, name: string) {
  const data = files[name];
  if (!data) throw Error(`Missing compiler component: ${name}`);
  return data;
}

function messageOf(error: unknown) {
  return error instanceof Error && error.message ? error.message : String(error);
}

// A fresh worker owns exactly one program. No user source leaves this worker
// for compilation; the main thread supplies the verified compiler files.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const encoder = new TextEncoder();
const tccPathLimit = 1023;
const tccPathError = `Linux TinyCC paths must fit in ${tccPathLimit} bytes including /packages/<name>/.`;
const diagnostics: WorkerResult['diagnostics'][number][] = [];
const maxBytes = 256 * 1024;
const limitMessage = 'Output limit reached (256 KiB)';
let bytesWritten = 0;

function account(bytes: number) {
  bytesWritten += bytes;
  if (bytesWritten > maxBytes) throw Error(limitMessage);
}

// Decode each stream once. A UTF-8 sequence can span multiple writes, even
// when the program writes to the other descriptor between them.
function stream() {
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
const stdout = stream(),
  stderr = stream();

function logLine(line: string) {
  stderr.write(encoder.encode(line + '\n'));
}

function loadScript(files: Files, name: string) {
  const url = URL.createObjectURL(new Blob([component(files, name + '.js')], { type: 'text/javascript' }));
  try {
    importScripts(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function factory(files: Files, name: string) {
  if (!self.headless) loadScript(files, name);
  return self.createTool;
}

async function unpack(data: ArrayBuffer) {
  const zipped = new Blob([data]).stream();
  return new Response(zipped.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// NIF and stdout can contain arbitrary bytes. Replacement characters would
// make different byte streams look identical to a comparison.
function preview(bytes: Uint8Array): Output {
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

// Generated files can include the entire JS runtime. Keep them separate
// from the compiler log (including compile-time echo) and never execute them.
let generated: Output | undefined;
function emit(fs: ToolFS, path: string) {
  if (fs.stat(path).size > 2 * 1024 * 1024) throw Error('Generated code exceeds 2 MiB');
  const bytes = fs.readFile(path);
  generated = path.endsWith('.nif')
    ? { ...preview(bytes), nif: new Blob([bytes], { type: 'application/octet-stream' }) }
    : { output: decoder.decode(bytes) };
  return 0;
}

function writeFile(fs: ToolFS, path: string, data: string | Uint8Array) {
  const end = path.lastIndexOf('/');
  if (end > 0) fs.mkdirTree(path.slice(0, end));
  fs.writeFile(path, data);
}

// Keep project modules and package inputs outside the SDK. Nimony reuses
// the same source bytes across multiple tools, each with a fresh MEMFS.
async function mountProject(
  { modules = [], packages = [] }: RunInput,
  target: 'Nim' | 'Nimony' | 'Linux',
  write: (path: string, data: string | Uint8Array) => void,
) {
  const includes = new Map<string, Uint8Array>();
  const linux = target === 'Linux';
  for (const [path, text] of modules) {
    if (!/^\w[\w.+-]*(?:\/\w[\w.+-]*)*\.nim$/.test(path)) throw Error('Invalid Nim module path.');
    if (path === 'main.nim') throw Error('Duplicate main.nim.');
    write((target === 'Nimony' ? '/src/' : '/tmp/') + path, text);
  }
  if (!packages.length) return includes;

  for (const { name, files } of packages) {
    if (!/^\w[\w.-]*$/.test(name)) throw Error('Invalid package name.');
    for (const { path, data } of files) {
      if (!resourcePath(path)) throw Error('Invalid package path.');
      const kind = resourceKind(path, name);
      if (kind === 'unsupported' || kind === 'overlong') continue;
      if (target === 'Nimony' && kind !== 'module') continue;
      const bytes = new Uint8Array(await data.arrayBuffer());
      write(`/packages/${name}/${path}`, bytes);
      // Pass only validated inputs to the C toolchain, never arbitrary
      // paths read back from Nim's compile-time filesystem.
      if (kind === 'header' || (linux && kind === 'unit')) {
        includes.set(`packages/${name}/${path}`, bytes);
      }
    }
  }
  if (linux) {
    // TinyCC truncates long includes and can silently open a different file.
    for (const path of includes.keys()) {
      const bytes = encoder.encode('/' + path);
      if (bytes.length > tccPathLimit && includes.has(decoder.decode(bytes.subarray(1, tccPathLimit)))) {
        throw Error(tccPathError);
      }
    }
  }
  return includes;
}

async function compileNim(
  files: Files,
  source: string,
  format: string,
  { defines, opt, checks, bounds }: Options,
  project: RunInput,
): Promise<number | NimBuild> {
  const nim = await factory(
    files,
    'nim',
  )({
    wasmBinary: component(files, 'nim.wasm'),
    thisProgram: '/nim/bin/nim',
    getPreloadedPackage: () => component(files, 'nim.data'),
    diagnostic: (item) => diagnostics.push(item),
    // Emscripten's line-oriented print callbacks drop NUL before accounting.
    stdout: stderr.put,
    stderr: stderr.put,
  });
  const fs = nim.FS;
  fs.symlink('/nim/bin/nim', '/proc/self/exe');
  fs.mkdir('/out');
  fs.writeFile('/tmp/main.nim', source);
  const linux = !self.headless && format === 'run' && project.linux;
  const includes = self.headless
    ? new Map<string, Uint8Array>()
    : await mountProject(project, linux ? 'Linux' : 'Nim', (file, data) => writeFile(fs, file, data));
  if (linux) {
    // Old releases assume TinyCC always means x86. Patch only the temporary
    // Linux copy, never the original package, WASI, or generated-code views.
    for (const path of ['/nim/lib/std/sysatomics.nim', '/nim/lib/system/atomics.nim']) {
      if (!fs.analyzePath(path).exists) continue;
      const original = fs.readFile(path, { encoding: 'utf8' });
      let text = original;
      if (text.includes('__tcc_cas')) {
        text = text.replace('elif defined(tcc):', 'elif defined(tcc) and not defined(arm64):');
      }
      // cpuRelax's inline assembler is not accepted by ARM64 TinyCC.
      text = text.replace(
        'asm volatile("" ::: "memory");',
        '{ extern int sched_yield(void); sched_yield(); }',
      );
      if (text !== original) fs.writeFile(path, text);
    }
  }
  const target = linux ? (linux.mode === 'single' ? 'linuxarm' : 'linuxthreads') : format;
  const args = [target, ...defines.map((d) => 'define:' + d), 'opt:' + opt];
  if (checks !== undefined) args.push('checks:' + (checks ? 'on' : 'off'));
  if (bounds !== undefined) args.push('boundchecks:' + (bounds ? 'on' : 'off'));
  const expand = format === 'macro' || format === 'arc';
  if (expand) {
    if (typeof project.target !== 'string' || !/^[a-z]\w{0,127}$/i.test(project.target)) {
      throw Error('Enter a macro or procedure name.');
    }
    args.push('expand' + format + ':' + project.target);
  }
  const code = nim.callMain(args);
  // Emscripten can convert a thrown write callback to EIO and keep going.
  if (bytesWritten > maxBytes) throw Error(limitMessage);
  if (code) throw Error(diagnostics.length || bytesWritten ? '' : `Nim exited with code ${code}`);
  // callMain can return 0 after a compile-time quit(0), with no output.
  const names = fs.readdir('/out');
  if (!self.headless && format !== 'run') {
    if (expand || ['ast', 'typed', 'check'].includes(format)) {
      if (names.includes('report')) {
        if (expand && !fs.stat('/out/report').size) {
          throw Error(
            `No expansion found for ${project.target ?? ''}. Check the name and call it in your program.`,
          );
        }
        return emit(fs, '/out/report');
      }
    } else if (format === 'js') {
      if (fs.readdir('/tmp').includes('main.js')) return emit(fs, '/tmp/main.js');
    } else {
      // Nim 2.4 writes <module>.<project>.nim2.nif; only main has equal hashes.
      const name =
        format === 'nif' ? names.find((f) => /^([^.]+)\.\1\.nim2\.nif$/.test(f)) : '@mmain.nim.' + format;
      if (name && names.includes(name)) return emit(fs, '/out/' + name);
    }
    throw Error('Compiler exited without generating a file.');
  }
  const sources = names.filter((name) => name.endsWith('.c')).map((name) => fs.readFile('/out/' + name));
  if (!sources.length) throw Error('Compiler exited without generating a file.');
  const hasPackageCList = names.includes('package-c');
  if (linux && hasPackageCList) {
    const list = fs.readFile('/out/package-c', { encoding: 'utf8' });
    const units = list ? list.split('\n') : [];
    for (const path of new Set(units)) {
      if (!path.startsWith('/packages/') || !path.endsWith('.c') || !includes.has(path.slice(1))) {
        throw Error('Linux .compile requires a C source in an installed package.');
      }
      if (encoder.encode(path).length > tccPathLimit) throw Error(tccPathError);
      // A numbered translation unit keeps tool arguments fixed while nested
      // quoted includes resolve relative to the original C source.
      sources.push(encoder.encode(`#include "${path}"\n`));
    }
  }
  return { sources, includes, hasPackageCList, header: fs.readFile('/nim/lib/nimbase.h') };
}

// All three paths share linking and validation. Only Run starts the program.
const linksWasm = (format: string) => ['run', 'wasm', 'wat'].includes(format);
const runtime: { -readonly [K in keyof WorkerResult]?: WorkerResult[K] } = {};
let started: number;
async function runWasm(
  bytes: Bytes,
  format: string,
  execute: (module: WebAssembly.Module) => Promise<number>,
) {
  const module = await WebAssembly.compile(bytes);
  runtime.compiled = true;
  runtime.compileMs = performance.now() - started;
  if (!self.headless) {
    runtime.wasm = new Blob([bytes], { type: 'application/wasm' });
    runtime.imports = WebAssembly.Module.imports(module);
    runtime.exports = WebAssembly.Module.exports(module);
  }
  if (format === 'wasm') {
    generated = { output: `Built main.wasm (${bytes.byteLength} bytes).\n` };
    return 0;
  }
  if (!self.headless && format === 'wat') {
    importScripts('../compilers/wabt/wabt.js');
    const wabt = await self.WabtModule();
    const binary = wabt.readWasm(bytes, { readDebugNames: true });
    try {
      binary.applyNames();
      const output = binary.toText({ foldExprs: false, inlineExport: false });
      if (encoder.encode(output).length > 2 * 1024 * 1024) throw Error('Generated code exceeds 2 MiB');
      generated = { output };
      return 0;
    } finally {
      binary.destroy();
    }
  }
  reply({ version: protocol, type: 'stage', stage: 'Running' });
  const start = performance.now();
  try {
    return await execute(module);
  } catch (error) {
    runtime.trap = messageOf(error);
    throw error;
  } finally {
    runtime.runMs = performance.now() - start;
  }
}

async function runCases(execute: Execute, cases: RunInput['cases'] = []) {
  if (cases[0]?.expected === undefined) {
    return execute(encoder.encode(cases[0]?.input ?? ''), stdout.write);
  }
  const results: NonNullable<WorkerResult['cases']>[number][] = [];
  let exit = 0;
  for (const { input, expected } of cases) {
    const out = stream();
    let code = 1,
      trap;
    try {
      code = await execute(encoder.encode(input), out.write, true);
    } catch (error) {
      // Copy and output limits apply to the entire set of cases.
      if ((record(error) && (error.code === 'ENOBUFS' || error.code === 'EFBIG')) || bytesWritten > maxBytes)
        throw error;
      trap = messageOf(error);
      logLine(`Case ${results.length + 1}: ${trap}`);
    }
    exit ||= code;
    const { output: actual, escaped } = out.preview();
    results.push({ input, expected: expected ?? '', actual, code, escaped, trap });
  }
  runtime.cases = results;
  // Keep case boundaries and exit codes in Diff and Copy, even without newlines.
  const lines = results.map(
    ({ actual, code, escaped, trap }, i) =>
      `Case ${i + 1} · ${trap ? 'Trap' : `Exit ${code}`} · ${escaped ? 'Bytes ' : ''}${JSON.stringify(actual)}`,
  );
  generated = { output: lines.join('\n') };
  return exit;
}

async function runLinux(job: Job, result: NimBuild, linux: NonNullable<RunInput['linux']>) {
  const { files, options } = job;
  // An unversioned bridge may only emit a nonempty list. Never guess which .c files Nim selected.
  const missingList =
    !result.hasPackageCList && [...result.includes.keys()].some((path) => path.endsWith('.c'));
  if (missingList && job.packageC && job.bridgeVersion === 1) {
    throw Error('The Nim bridge is missing its package C list. Rebuild this compiler.');
  }
  const assets: Files = {};
  await Promise.all(
    Object.keys(files)
      .filter((name) => name.endsWith('.gz'))
      .map(async (name) => {
        assets[name.slice(0, -3)] = await unpack(component(files, name));
      }),
  );
  loadScript(assets, 'linux');
  if (linux.display) loadScript(assets, 'display');
  runtime.linux = true;
  let program;
  try {
    program = await self.nimLinux.build(
      result,
      assets,
      options.opt,
      maxBytes,
      stderr.write,
      linux.display ? self.nimDisplay.start : null,
    );
    if (missingList) {
      const hint =
        'The Nim bridge listed no C sources. If your package uses {.compile.}, rebuild this compiler or select a newer build.';
      if (program) runtime.bridgeWarning = hint;
      else logLine(hint);
    }
    if (!program) return 1;
    runtime.compiled = true;
    runtime.compileMs = performance.now() - started;
    // The display reports Running once Xwayland is ready for the guest.
    reply({ version: protocol, type: 'stage', stage: linux.display ? 'Starting display' : 'Running' });
    const start = performance.now();
    try {
      return await runCases(program.run, job.project.cases);
    } finally {
      runtime.runMs = performance.now() - start;
    }
  } catch (error) {
    if (record(error) && error.code === 'ENOBUFS') account(maxBytes + 1);
    throw error;
  } finally {
    await program?.stop();
  }
}

async function runNim(job: Job) {
  const { files, source, format, options, project } = job;
  const link = linksWasm(format);
  reply({
    version: protocol,
    type: 'stage',
    stage: link || format === 'check' ? 'Checking' : 'Compiling',
  });
  const result = await compileNim(files, source, link ? 'run' : format, options, project);
  if (typeof result === 'number') return result;
  const { sources, header } = result;
  reply({ version: protocol, type: 'stage', stage: 'Compiling' });
  if (!self.headless && format === 'run' && project.linux) return runLinux(job, result, project.linux);
  if (!self.headless) loadScript(files, 'wasi');
  const sysroot = readLibrary(new Uint8Array(await unpack(component(files, 'sysroot.gz'))), decoder);
  sysroot.push(['nimbase.h', header], ...result.includes);
  sources.push(new Uint8Array(component(files, 'wasi_main.c')));
  const clang = await WebAssembly.compile(await unpack(component(files, 'clang.wasm.gz')));
  const lld = await WebAssembly.compile(await unpack(component(files, 'lld.wasm.gz')));
  const bytes = await self.nimWasi.build(clang, lld, sysroot, sources, stderr.write, options.opt);
  return runWasm(bytes, format, (module) =>
    runCases((input, write) => self.nimWasi.run(module, write, stderr.write, input), project.cases),
  );
}

function compilerMessage(text: string) {
  const line = text.replace(ansiColor, '');
  const match = line.match(/^(.+?\.nim)\((\d+),\s*(\d+)\)\s+(Error|Warning):\s*(.*)$/);
  if (match) {
    const [, file = '', row = '', col = '', level = '', message = ''] = match;
    const hint = message === "undeclared identifier: 'echo'" ? '\nTry adding: import std/syncio' : '';
    diagnostics.push({ file, line: +row, column: +col, level, message: message + hint });
  } else if (/^\[Error\] cannot open: .*\.s\.nif /.test(line)) {
    logLine('Module unavailable in this Nimony build. Standard modules must be precompiled.');
  } else {
    logLine(line);
  }
}

async function runNimony({
  files,
  source,
  format,
  options: { defines, opt, checks, bounds },
  project,
  bridgeVersion,
}: Job) {
  const multiple = !!(project.modules?.length || project.packages?.length);
  if (multiple && bridgeVersion !== 1)
    throw Error('This Nimony build does not support project modules or packages. Update Nimony to use them.');

  const std = readLibrary(new Uint8Array(await unpack(component(files, 'stdlib.gz'))), decoder);
  const checked = std.filter(([file]) => !file.endsWith('.x.nif'));
  const libs = std.filter(([file]) => file.endsWith('.x.nif'));
  const tools = new Map<string, typeof self.createTool>();
  const id = 'mai3r4ykk'; // The single-file entry point in webparse.
  const main = { id, path: '/src/main.nim', include: false };
  const sources = new Map<string, string | Uint8Array>([[main.path, source]]);
  await mountProject(project, 'Nimony', (path, data) => sources.set(path, data));
  // Two packages and the project can all contain common.nim.
  const ids = new Map(
    [...sources.keys()].sort().map((path, i) => [path, path === main.path ? id : `web_${i}`]),
  );

  // Each CLI gets a fresh MEMFS. Only the files needed by the next stage
  // cross heaps. In particular a package cannot supply precompiled NIF.
  type Inputs = Iterable<[string, string | Uint8Array]>;
  async function stage(name: string, args: string[], ...inputs: Inputs[]) {
    let create = tools.get(name);
    if (!create) {
      create = factory(files, name);
      tools.set(name, create);
    }
    const exe = '/nimony/bin/' + name;
    // A module can ask for a dependency before finishing. Only a completed
    // attempt contributes diagnostics.
    const messages: string[] = [];
    let length = 0;
    function print(line: string) {
      if (name !== 'nimsem' || !multiple) compilerMessage(line);
      else if ((length += line.length + 1) <= maxBytes) messages.push(line);
    }
    const tool = await create({
      wasmBinary: component(files, name + '.wasm'),
      thisProgram: exe,
      print,
      printErr: print,
    });
    const fs = tool.FS;
    fs.mkdirTree('/nimony/bin');
    fs.symlink(exe, '/proc/self/exe');
    fs.mkdirTree('/src/out');
    fs.chdir('/src');
    for (const group of inputs) {
      for (const [file, data] of group) {
        writeFile(fs, file, data);
        // Keep parsed files and checked indexes newer than their sources.
        if (file.endsWith('.nim')) fs.utime(file, 1, 1);
      }
    }
    const code = tool.callMain(args);
    if (name === 'nimsem' && bridgeVersion === 1 && code === 75) {
      const request: unknown = JSON.parse(fs.readFile('request.json', { encoding: 'utf8' }));
      return { fs, request: readNimonyRequest(request, ids) };
    }
    if (length > maxBytes) account(length);
    for (const line of messages) compilerMessage(line);
    if (code) throw Error(diagnostics.length || bytesWritten ? '' : `${name} exited with code ${code}`);
    return { fs };
  }

  // Bare --flags disables both checks. A trailing colon would consume the next argument.
  const modes = (bounds === false ? '' : 'b') + (checks === false ? '' : 'r');
  const flags = modes ? '--flags:' + modes : '--flags';
  const check = [
    '--base:.',
    '--cpu:wasm32',
    '--os:standalone',
    '--bits:32',
    '--define:nimNativeAlloc',
    ...defines.map((d) => '--define:' + d),
    flags,
    '--nimcache:.',
    '--stdcachedir:/std',
  ];
  if (multiple) {
    check.push('--path:/src');
    for (const pkg of project.packages ?? []) check.push('--path:/packages/' + pkg.name);
  }

  reply({ version: protocol, type: 'stage', stage: 'Checking' });
  const stack = [main];
  const plan: string[] = [];
  const parsed = new Map<string, Bytes | string>();
  if (multiple) parsed.set('modules.json', JSON.stringify(Object.fromEntries(ids)));
  const modules = new Map<string, Bytes>();
  // Follow the checker's actual imports, including conditional and nested ones.
  // Resume each importer with its dependencies in a fresh filesystem.
  for (;;) {
    const mod = stack.at(-1);
    if (!mod) break;
    const input = mod.id + '.p.nif';
    if (!parsed.has(input)) {
      const data = sources.get(mod.path);
      if (data === undefined) throw Error('Missing Nimony source file.');
      const { fs } = await stage('webparse', multiple ? [mod.path, input] : [], [[mod.path, data]]);
      parsed.set(input, fs.readFile(input));
    }
    if (mod.include) {
      stack.pop();
      continue;
    }
    const args = [...check, 'm', ...(mod === main ? ['--isMain'] : []), input];
    const { fs, request: next } = await stage('nimsem', args, sources, checked, parsed, modules);
    if (next) {
      if (stack.some((m) => m.path === next.path)) {
        const cycle = [...stack, next].map((m) => m.path.replace(/^\/src\//, '')).join(' -> ');
        const message = 'Nimony import cycle: ' + cycle;
        if (!next.location) throw Error(message);
        compilerMessage(next.location + ' Error: ' + message);
        return 1;
      }
      if (next.include ? parsed.has(next.id + '.p.nif') : modules.has(next.id + '.s.nif'))
        throw Error('Repeated Nimony module request.');
      stack.push(next);
      continue;
    }
    if (mod === main && format === 'nif') return emit(fs, id + '.s.nif');
    for (const file of [mod.id + '.s.nif', mod.id + '.s.idx.nif']) modules.set(file, fs.readFile(file));
    plan.push(mod.id);
    stack.pop();
  }
  if (format === 'check') {
    generated = { output: 'Check passed.\n' };
    return 0;
  }
  parsed.clear();
  sources.clear();

  reply({ version: protocol, type: 'stage', stage: 'Compiling' });
  const target = ['--bits:32', '--cpu:le', '--outdir:out'];
  const lowered = new Map<string, Bytes>();
  for (const mod of plan) {
    const { fs } = await stage(
      'shoggoth',
      [
        'c',
        ...target,
        '--os:Standalone',
        '--stdcachedir:/std',
        flags,
        ...(mod === id ? ['--isMain'] : []),
        '--app:console',
        mod + '.s.nif',
      ],
      checked,
      modules,
    );
    const file = 'out/' + mod + '.x.nif';
    lowered.set(file, fs.readFile(file));
  }
  modules.clear();

  // Eliminate dead code across all modules, with main as the entry point.
  const artifacts = new Map<string, Bytes>();
  const entry = 'out/' + id + '.x.nif';
  const inputs = [
    entry,
    ...[...lowered.keys()].filter((path) => path !== entry),
    ...libs.map(([path]) => path),
  ];
  {
    const { fs } = await stage('shoggoth', ['d', ...target, ...inputs], lowered, libs);
    for (const file of fs.readdir('out')) {
      if (file.endsWith('.c.nif')) artifacts.set('out/' + file, fs.readFile('out/' + file));
    }
  }
  lowered.clear();
  let input = 'out/' + id + '.c.nif';
  if (opt !== 'none') {
    reply({ version: protocol, type: 'stage', stage: 'Optimizing' });
    // Keep originals in out/ for cross-module inlining and optimized siblings in ./.
    const files = [...artifacts.keys()];
    const { fs } = await stage(
      'shoggoth',
      ['opt', '--cpu:wasm32', '--bits:32', '--outdir:.', ...files],
      artifacts,
    );
    for (const path of files) {
      const file = path.slice('out/'.length);
      artifacts.set(file, fs.readFile(file));
    }
    input = id + '.c.nif';
  }
  const platform = ['--plat:standalone', '--plat:wasm32'];
  if (format === 'js') {
    const { fs } = await stage('jorogumo', ['j', ...platform, '--browser', '-o:main.js', input], artifacts);
    return emit(fs, 'main.js');
  }
  if (!linksWasm(format)) {
    const file = 'out/' + id + '.' + (format === 'llvm' ? 'll' : format);
    const { fs } = await stage(
      'lengc',
      [format, ...platform, '--bits:32', '--compileOnly', '--isMain', '--nimcache:out', input],
      artifacts,
    );
    return emit(fs, file);
  }
  const { fs } = await stage('jorogumo', ['w', ...platform, '-o:main.wasm', input], artifacts);
  if (format === 'run' && project.cases?.length) runtime.inputIgnored = true;
  return runWasm(fs.readFile('main.wasm'), format, runStandalone);
}

function entryPoint(value: unknown): value is () => void {
  return typeof value === 'function';
}

async function runStandalone(module: WebAssembly.Module) {
  const exit = new Error('exit');
  let code = 0;
  const instance = await WebAssembly.instantiate(module, {
    env: {
      nim_write(fd: number, buf: number, len: number) {
        if (fd !== 1 && fd !== 2) return -1;
        const target = fd === 1 ? stdout : stderr;
        const memory = instance.exports.memory;
        if (!(memory instanceof WebAssembly.Memory)) throw Error('Missing WebAssembly memory.');
        target.write(new Uint8Array(memory.buffer, buf, len));
        return len;
      },
      nim_exit(status: number) {
        code = status;
        throw exit;
      },
    },
  });
  try {
    const start = instance.exports._start;
    if (!entryPoint(start)) throw Error('Missing WebAssembly entry point.');
    start();
  } catch (error) {
    if (error !== exit) throw error;
  }
  return code;
}

self.onmessage = async ({ data }: MessageEvent<unknown>) => {
  // Never let a malformed request fall back to Run mode.
  if (
    !record(data) ||
    data.version !== protocol ||
    data.type !== 'compile' ||
    !isJob(data.payload) ||
    (self.headless && !isSdkJob(data.payload))
  ) {
    reply({
      version: protocol,
      type: 'error',
      error: 'Incompatible compiler client. Reload the page.',
    });
    return;
  }
  self.onmessage = null;
  const { engine, format } = data.payload;
  let code = 1,
    failure = '';
  started = performance.now();
  try {
    code = await (!self.headless && engine === 'Nimony' ? runNimony : runNim)(data.payload);
  } catch (error) {
    if (record(error) && error.name === 'ExitStatus' && typeof error.status === 'number') code = error.status;
    else if (!(error instanceof Error && error.message === '')) failure = messageOf(error) + '\n';
  }
  // A compile-time quit(0) throws ExitStatus before emit() runs.
  if (code === 0 && format !== 'run' && generated === undefined) {
    code = 1;
    failure = 'Compiler exited without generating a file.\n';
  }
  // Emscripten may translate a thrown print callback into errno 29 (EIO).
  // Never compare a truncated stream or a host error as program stdout.
  if (bytesWritten > maxBytes) {
    reply({
      version: protocol,
      type: 'result',
      format,
      truncated: true,
      compiled: runtime.compiled,
      code: 1,
      output: '',
      stderr: limitMessage + '\n',
      diagnostics: [],
    });
  } else {
    const result = generated ?? stdout.preview();
    reply({
      version: protocol,
      type: 'result',
      format,
      code,
      ...result,
      ...runtime,
      stderr: stderr.text() + failure,
      diagnostics,
    });
  }
};
