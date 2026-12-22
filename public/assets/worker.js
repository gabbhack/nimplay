// A fresh worker owns exactly one program. No user source leaves this worker
// for compilation; the main thread supplies the verified compiler files.
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const diagnostics = [];
const maxBytes = 256 * 1024;
const limitMessage = 'Output limit reached (256 KiB)';
let output = '', stderr = '', bytesWritten = 0;

function account(bytes) {
  bytesWritten += bytes;
  if (bytesWritten > maxBytes) throw Error(limitMessage);
}

function write(text) {
  account(encoder.encode(text).byteLength);
  output += text;
}

function factory(files, name) {
  const url = URL.createObjectURL(new Blob([files[name + '.js']], { type: 'text/javascript' }));
  try {
    importScripts(url);
    return self.createTool;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function runNim(files, source) {
  const vm = await factory(files, 'nim')({
    wasmBinary: files['nim.wasm'],
    getPreloadedPackage: () => files['nim.data'],
    diagnostic: item => diagnostics.push(item),
    print: line => write(line + '\n'),
    printErr(line) {
      // VM stack frames and compiler messages are not part of stdout for Diff.
      const text = line.replace(/\x1b\[[0-9;]*m/g, '') + '\n';
      account(encoder.encode(text).byteLength);
      stderr += text;
    },
  });
  postMessage({ stage: 'Running' });
  return vm.ccall('runScript', 'number', ['string'], [source]);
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
  const line = text.replace(/\x1b\[[0-9;]*m/g, '');
  const match = line.match(/^(.+?\.nim)\((\d+),\s*(\d+)\)\s+(Error|Warning):\s*(.*)$/);
  if (match) {
    const [, file, row, col, level, message] = match;
    const hint = message === "undeclared identifier: 'echo'" ? '\nTry adding: import std/syncio' : '';
    diagnostics.push({ file, line: +row, column: +col, level, message: message + hint });
  } else if (/^\[Error\] cannot open: .*\.s\.nif /.test(line)) {
    write('Module unavailable in the browser build of Nimony. Only bundled standard modules can be imported.\n');
  } else {
    write(line + '\n');
  }
}

async function runNimony(files, source) {
  const zipped = new Blob([files['stdlib.gz']]).stream();
  const raw = await new Response(zipped.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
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
      wasmBinary: files[name + '.wasm'], thisProgram: exe,
      print: compilerMessage, printErr: compilerMessage,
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
    if (code) throw Error(diagnostics.length || output ? '' : `${name} exited with code ${code}`);
    // Dead-code elimination emits a .c.nif for every reachable module.
    if (!results) results = fs.readdir('out').filter(f => f.endsWith('.c.nif')).map(f => 'out/' + f);
    for (const file of results) artifacts[file] = fs.readFile(file);
  }

  const lowered = file => file.endsWith('.x.nif');
  const checked = file => !lowered(file);
  postMessage({ stage: 'Checking' });
  await stage('webparse', [], [id + '.p.nif']);
  await stage('nimsem', ['--base:.', '--cpu:wasm32', '--os:standalone', '--bits:32',
    '--define:nimNativeAlloc', '--nimcache:.', '--stdcachedir:/std', 'm', '--isMain',
    id + '.p.nif'], [id + '.s.nif', id + '.s.idx.nif'], checked);

  postMessage({ stage: 'Compiling' });
  const target = ['--bits:32', '--cpu:le', '--outdir:out'];
  await stage('shoggoth', ['c', ...target, '--os:Standalone', '--stdcachedir:/std',
    '--flags:br', '--isMain', '--app:console', id + '.s.nif'], ['out/' + id + '.x.nif'], checked);
  const libs = std.map(([file]) => file).filter(lowered);
  await stage('shoggoth', ['d', ...target, 'out/' + id + '.x.nif', ...libs],
    null, lowered);
  await stage('jorogumo', ['w', '--plat:standalone', '--plat:wasm32', '-o:main.wasm',
    'out/' + id + '.c.nif'], ['main.wasm']);

  postMessage({ stage: 'Running' });
  const exit = new Error('exit');
  let code = 0;
  const { instance } = await WebAssembly.instantiate(artifacts['main.wasm'], {
    env: {
      nim_write(fd, buf, len) {
        const bytes = new Uint8Array(instance.exports.memory.buffer, buf, len);
        account(bytes.byteLength);
        output += decoder.decode(bytes, { stream: true });
        return len;
      },
      nim_exit(status) { code = status; throw exit; },
    },
  });
  try {
    instance.exports._start();
  } catch (error) {
    if (error !== exit) throw error;
  }
  output += decoder.decode();
  return code;
}

self.onmessage = async ({ data: { engine, files, source } }) => {
  let code = 1;
  try {
    code = await (engine === 'Nimony' ? runNimony : runNim)(files, source);
  } catch (error) {
    if (error.name === 'ExitStatus') code = error.status;
    else if (error.message !== '') output += (error.message || String(error)) + '\n';
  }
  // Emscripten may translate a thrown print callback into errno 29 (EIO).
  // Report the original limit violation even when the VM caught that error.
  if (bytesWritten > maxBytes) {
    code = 1;
    output = limitMessage + '\n';
    stderr = '';
    diagnostics.length = 0;
  }
  postMessage({ code, output, stderr, diagnostics });
};
