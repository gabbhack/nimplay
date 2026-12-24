import { resourcePath, resourceKind } from '../domain/package-resources.ts';
import { ansiColor, protocol } from './protocol.ts';

// A fresh worker owns exactly one program. No user source leaves this worker
// for compilation; the main thread supplies the verified compiler files.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const encoder = new TextEncoder();
const diagnostics = [];
const maxBytes = 256 * 1024;
const limitMessage = 'Output limit reached (256 KiB)';
let bytesWritten = 0;

function account(bytes) {
  bytesWritten += bytes;
  if (bytesWritten > maxBytes) throw Error(limitMessage);
}

// Decode each stream once. A UTF-8 sequence can span multiple writes, even
// when the program writes to the other descriptor between them.
function stream() {
  const data = new Uint8Array(maxBytes);
  let length = 0;
  return {
    put(byte) {
      account(1);
      data[length++] = byte;
    },
    write(bytes) {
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

function logLine(line) {
  stderr.write(encoder.encode(line + '\n'));
}

function loadScript(files, name) {
  const url = URL.createObjectURL(new Blob([files[name + '.js']], { type: 'text/javascript' }));
  try {
    importScripts(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function factory(files, name) {
  loadScript(files, name);
  return self.createTool;
}

async function unpack(data) {
  const zipped = new Blob([data]).stream();
  return new Response(zipped.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

// NIF and stdout can contain arbitrary bytes. Replacement characters would
// make different byte streams look identical to a comparison.
function preview(bytes) {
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
let generated;
function emit(fs, path) {
  if (fs.stat(path).size > 2 * 1024 * 1024) throw Error('Generated code exceeds 2 MiB');
  const bytes = fs.readFile(path);
  generated = path.endsWith('.nif')
    ? { ...preview(bytes), nif: new Blob([bytes], { type: 'application/octet-stream' }) }
    : { output: decoder.decode(bytes) };
  return 0;
}

// Never derive a tool argument or a path into the SDK from a shared file
// name. Project files are Nim modules; package resources stay in /packages.
async function mountProject(fs, { modules = [], packages = [] }, linux) {
  const includes = new Map();
  function write(root, path, data) {
    const file = `${root}/${path}`;
    fs.mkdirTree(file.slice(0, file.lastIndexOf('/')));
    fs.writeFile(file, data);
  }
  for (const [path, text] of modules) {
    if (!/^\w[\w.+-]*(?:\/\w[\w.+-]*)*\.nim$/.test(path)) throw Error('Invalid Nim module path.');
    if (path === 'main.nim') throw Error('Duplicate main.nim.');
    write('/tmp', path, text);
  }
  if (!packages.length) return includes;

  for (const { name, files } of packages) {
    if (!/^\w[\w.-]*$/.test(name)) throw Error('Invalid package name.');
    for (const { path, data } of files) {
      if (!resourcePath(path)) throw Error('Invalid package path.');
      const kind = resourceKind(path);
      if (kind === 'unsupported') continue;
      const bytes = new Uint8Array(await data.arrayBuffer());
      write('/packages/' + name, path, bytes);
      // Pass only validated inputs to the C toolchain, never arbitrary
      // paths read back from Nim's compile-time filesystem.
      if (kind === 'header' || (linux && kind === 'unit')) {
        includes.set(`packages/${name}/${path}`, bytes);
      }
    }
  }
  return includes;
}

async function compileNim(files, source, format, { defines, opt, checks, bounds }, project) {
  const nim = await factory(
    files,
    'nim',
  )({
    wasmBinary: files['nim.wasm'],
    thisProgram: '/nim/bin/nim',
    getPreloadedPackage: () => files['nim.data'],
    diagnostic: (item) => diagnostics.push(item),
    // Emscripten's line-oriented print callbacks drop NUL before accounting.
    stdout: stderr.put,
    stderr: stderr.put,
  });
  const fs = nim.FS;
  fs.symlink('/nim/bin/nim', '/proc/self/exe');
  fs.mkdir('/out');
  fs.writeFile('/tmp/main.nim', source);
  const linux = format === 'run' && project.linux;
  const includes = await mountProject(fs, project, linux);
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
  if (format !== 'run') {
    if (expand || ['ast', 'typed', 'check'].includes(format)) {
      if (names.includes('report')) {
        if (expand && !fs.stat('/out/report').size) {
          throw Error(
            `No expansion found for ${project.target}. Check the name and call it in your program.`,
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
      if (names.includes(name)) return emit(fs, '/out/' + name);
    }
    throw Error('Compiler exited without generating a file.');
  }
  const sources = names.filter((name) => name.endsWith('.c')).map((name) => fs.readFile('/out/' + name));
  if (!sources.length) throw Error('Compiler exited without generating a file.');
  if (linux && names.includes('package-c')) {
    const list = fs.readFile('/out/package-c', { encoding: 'utf8' });
    const units = list ? list.split('\n') : [];
    for (const path of new Set(units)) {
      if (!path.startsWith('/packages/') || !path.endsWith('.c') || !includes.has(path.slice(1))) {
        throw Error('Linux .compile requires a C source in an installed package.');
      }
      // A numbered translation unit keeps tool arguments fixed while nested
      // quoted includes resolve relative to the original C source.
      sources.push(encoder.encode(`#include "${path}"\n`));
    }
  }
  return { sources, includes, header: fs.readFile('/nim/lib/nimbase.h') };
}

// All three paths share linking and validation. Only Run starts the program.
const linksWasm = (format) => ['run', 'wasm', 'wat'].includes(format);
const runtime = {};
let started;
async function runWasm(bytes, format, execute) {
  const module = await WebAssembly.compile(bytes);
  runtime.compiled = true;
  runtime.compileMs = performance.now() - started;
  runtime.wasm = new Blob([bytes], { type: 'application/wasm' });
  runtime.imports = WebAssembly.Module.imports(module);
  runtime.exports = WebAssembly.Module.exports(module);
  if (format === 'wasm') {
    generated = { output: `Built main.wasm (${bytes.byteLength} bytes).\n` };
    return 0;
  }
  if (format === 'wat') {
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
  postMessage({ version: protocol, type: 'stage', stage: 'Running' });
  const start = performance.now();
  try {
    return await execute(module);
  } catch (error) {
    runtime.trap = error.message || String(error);
    throw error;
  } finally {
    runtime.runMs = performance.now() - start;
  }
}

async function runCases(execute, cases = []) {
  if (cases[0]?.expected === undefined) {
    return execute(encoder.encode(cases[0]?.input ?? ''), stdout.write);
  }
  runtime.cases = [];
  let exit = 0;
  for (const { input, expected } of cases) {
    const out = stream();
    let code = 1,
      trap;
    try {
      code = await execute(encoder.encode(input), out.write, true);
    } catch (error) {
      // Propagate the Linux subprocess limit rather than reporting a case
      // trap and starting the next case with a fresh allowance.
      if (error.code === 'ENOBUFS' || bytesWritten > maxBytes) throw error;
      trap = error.message || String(error);
      logLine(`Case ${runtime.cases.length + 1}: ${trap}`);
    }
    exit ||= code;
    const { output: actual, escaped } = out.preview();
    runtime.cases.push({ input, expected, actual, code, escaped, trap });
  }
  // Keep case boundaries and exit codes in Diff and Copy, even without newlines.
  const lines = runtime.cases.map(
    ({ actual, code, escaped, trap }, i) =>
      `Case ${i + 1} · ${trap ? 'Trap' : 'Exit ' + code} · ${escaped ? 'Bytes ' : ''}${JSON.stringify(actual)}`,
  );
  generated = { output: lines.join('\n') };
  return exit;
}

async function runLinux(files, result, options, { linux, cases }) {
  const assets = {};
  await Promise.all(
    Object.keys(files)
      .filter((name) => name.endsWith('.gz'))
      .map(async (name) => {
        assets[name.slice(0, -3)] = await unpack(files[name]);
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
    if (!program) return 1;
    runtime.compiled = true;
    runtime.compileMs = performance.now() - started;
    // The display reports Running once Xwayland is ready for the guest.
    postMessage({ version: protocol, type: 'stage', stage: linux.display ? 'Starting display' : 'Running' });
    const start = performance.now();
    try {
      return await runCases(program.run, cases);
    } finally {
      runtime.runMs = performance.now() - start;
    }
  } catch (error) {
    if (error.code === 'ENOBUFS') account(maxBytes + 1);
    throw error;
  } finally {
    await program?.stop();
  }
}

async function runNim(files, source, format, options, project) {
  const link = linksWasm(format);
  postMessage({
    version: protocol,
    type: 'stage',
    stage: link || format === 'check' ? 'Checking' : 'Compiling',
  });
  const result = await compileNim(files, source, link ? 'run' : format, options, project);
  if (!link) return result;
  const { sources, header } = result;
  postMessage({ version: protocol, type: 'stage', stage: 'Compiling' });
  if (format === 'run' && project.linux) return runLinux(files, result, options, project);
  loadScript(files, 'wasi');
  const sysroot = library(new Uint8Array(await unpack(files['sysroot.gz'])));
  sysroot.push(['nimbase.h', header], ...result.includes);
  sources.push(new Uint8Array(files['wasi_main.c']));
  const clang = await WebAssembly.compile(await unpack(files['clang.wasm.gz']));
  const lld = await WebAssembly.compile(await unpack(files['lld.wasm.gz']));
  const bytes = await self.nimWasi.build(clang, lld, sysroot, sources, stderr.write, options.opt);
  return runWasm(bytes, format, (module) =>
    runCases((input, write) => self.nimWasi.run(module, write, stderr.write, input), project.cases),
  );
}

function library(bytes) {
  const header = bytes.indexOf(10);
  const sizes = JSON.parse(decoder.decode(bytes.subarray(0, header)));
  let offset = header + 1;
  return Object.entries(sizes).map(([name, size]) => {
    const data = bytes.subarray(offset, offset + size);
    offset += size;
    return [name, data];
  });
}

function compilerMessage(text) {
  const line = text.replace(ansiColor, '');
  const match = line.match(/^(.+?\.nim)\((\d+),\s*(\d+)\)\s+(Error|Warning):\s*(.*)$/);
  if (match) {
    const [, file, row, col, level, message] = match;
    const hint = message === "undeclared identifier: 'echo'" ? '\nTry adding: import std/syncio' : '';
    diagnostics.push({ file, line: +row, column: +col, level, message: message + hint });
  } else if (/^\[Error\] cannot open: .*\.s\.nif /.test(line)) {
    logLine(
      'Module unavailable in the browser build of Nimony. Only bundled standard modules can be imported.',
    );
  } else {
    logLine(line);
  }
}

async function runNimony(files, source, format, { defines, opt, checks, bounds }, project) {
  const raw = await unpack(files['stdlib.gz']);
  const std = library(new Uint8Array(raw));
  const modules = new Map();
  const artifacts = { 'main.nim': source };
  const id = 'mai3r4ykk'; // module suffix for main.nim, see src/webparse.nim

  // Each CLI gets its own Emscripten MEMFS. Copy only the needed inputs and
  // retain only the result(s) of this stage, never the compiler's heap.
  async function stage(name, args, results, include) {
    if (!modules.has(name)) modules.set(name, factory(files, name));
    const exe = '/nimony/bin/' + name;
    const tool = await modules.get(name)({
      wasmBinary: files[name + '.wasm'],
      thisProgram: exe,
      print: compilerMessage,
      printErr: compilerMessage,
    });
    const fs = tool.FS;
    fs.mkdirTree('/nimony/bin');
    fs.symlink(exe, '/proc/self/exe');
    fs.mkdirTree('/src/out');
    fs.chdir('/src');
    for (const [file, data] of Object.entries(artifacts)) fs.writeFile(file, data);
    if (include) {
      for (const [file, data] of std) {
        if (!include(file)) continue;
        fs.mkdirTree(file.slice(0, file.lastIndexOf('/')));
        fs.writeFile(file, data);
        // Keep the precompiled indexes newer than their sources.
        if (file.endsWith('.nim')) fs.utime(file, 1, 1);
      }
    }
    const code = tool.callMain(args);
    if (code) throw Error(diagnostics.length || bytesWritten ? '' : `${name} exited with code ${code}`);
    // A single output path is the requested file, not input to another tool.
    if (typeof results === 'string') return emit(fs, results);
    // Dead-code elimination emits a .c.nif for every reachable module.
    if (!results)
      results = fs
        .readdir('out')
        .filter((f) => f.endsWith('.c.nif'))
        .map((f) => 'out/' + f);
    for (const file of results) artifacts[file] = fs.readFile(file);
    return results;
  }

  const lowered = (file) => file.endsWith('.x.nif');
  const checked = (file) => !lowered(file);
  // Bare --flags disables both checks. A trailing colon would consume the next argument.
  const modes = (bounds === false ? '' : 'b') + (checks === false ? '' : 'r');
  const flags = modes ? '--flags:' + modes : '--flags';
  postMessage({ version: protocol, type: 'stage', stage: 'Checking' });
  await stage('webparse', [], [id + '.p.nif']);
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
    'm',
    '--isMain',
    id + '.p.nif',
  ];
  if (format === 'nif') return stage('nimsem', check, id + '.s.nif', checked);
  await stage('nimsem', check, [id + '.s.nif', id + '.s.idx.nif'], checked);
  if (format === 'check') {
    generated = { output: 'Check passed.\n' };
    return 0;
  }

  postMessage({ version: protocol, type: 'stage', stage: 'Compiling' });
  const target = ['--bits:32', '--cpu:le', '--outdir:out'];
  await stage(
    'shoggoth',
    [
      'c',
      ...target,
      '--os:Standalone',
      '--stdcachedir:/std',
      flags,
      '--isMain',
      '--app:console',
      id + '.s.nif',
    ],
    ['out/' + id + '.x.nif'],
    checked,
  );
  const libs = std.map(([file]) => file).filter(lowered);
  const inputs = await stage('shoggoth', ['d', ...target, 'out/' + id + '.x.nif', ...libs], null, lowered);
  let input = 'out/' + id + '.c.nif';
  if (opt !== 'none') {
    postMessage({ version: protocol, type: 'stage', stage: 'Optimizing' });
    // Optimize all reachable modules together. Keep the originals in out/
    // for cross-module inlining; emit the optimized siblings in ./.
    await stage(
      'shoggoth',
      ['opt', '--cpu:wasm32', '--bits:32', '--outdir:.', ...inputs],
      inputs.map((file) => file.slice('out/'.length)),
    );
    input = id + '.c.nif';
  }
  const platform = ['--plat:standalone', '--plat:wasm32'];
  if (format === 'js') {
    return stage('jorogumo', ['j', ...platform, '--browser', '-o:main.js', input], 'main.js');
  }
  if (!linksWasm(format)) {
    const file = 'out/' + id + '.' + (format === 'llvm' ? 'll' : format);
    return stage(
      'lengc',
      [format, ...platform, '--bits:32', '--compileOnly', '--isMain', '--nimcache:out', input],
      file,
    );
  }
  await stage('jorogumo', ['w', ...platform, '-o:main.wasm', input], ['main.wasm']);
  if (format === 'run' && project.cases?.length) runtime.inputIgnored = true;
  return runWasm(artifacts['main.wasm'], format, runStandalone);
}

async function runStandalone(module) {
  const exit = new Error('exit');
  let code = 0;
  const instance = await WebAssembly.instantiate(module, {
    env: {
      nim_write(fd, buf, len) {
        if (fd !== 1 && fd !== 2) return -1;
        const target = fd === 1 ? stdout : stderr;
        target.write(new Uint8Array(instance.exports.memory.buffer, buf, len));
        return len;
      },
      nim_exit(status) {
        code = status;
        throw exit;
      },
    },
  });
  try {
    instance.exports._start();
  } catch (error) {
    if (error !== exit) throw error;
  }
  return code;
}

self.onmessage = async ({ data }) => {
  const job = data?.payload;
  // Never let a malformed request fall back to Run mode.
  if (
    data?.version !== protocol ||
    data.type !== 'compile' ||
    typeof job?.format !== 'string' ||
    !job.format ||
    !job.options ||
    !job.files ||
    typeof job.source !== 'string' ||
    !['Nim', 'Nimony'].includes(job.engine)
  ) {
    postMessage({
      version: protocol,
      type: 'error',
      error: 'Incompatible compiler client. Reload the page.',
    });
    return;
  }
  self.onmessage = null;
  const { engine, files, source, format, options, project = {} } = job;
  let code = 1,
    failure = '';
  started = performance.now();
  try {
    code = await (engine === 'Nimony' ? runNimony : runNim)(files, source, format, options, project);
  } catch (error) {
    if (error.name === 'ExitStatus') code = error.status;
    else if (error.message !== '') failure = (error.message || String(error)) + '\n';
  }
  // A compile-time quit(0) throws ExitStatus before emit() runs.
  if (code === 0 && format !== 'run' && generated === undefined) {
    code = 1;
    failure = 'Compiler exited without generating a file.\n';
  }
  // Emscripten may translate a thrown print callback into errno 29 (EIO).
  // Never compare a truncated stream or a host error as program stdout.
  if (bytesWritten > maxBytes) {
    postMessage({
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
    postMessage({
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
