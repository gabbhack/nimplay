// Bundled separately: WASI, Nimony and code generation never load unkernel.
import { createKernel } from 'unkernel/web';

// Only fixed filenames cross the guest boundary. Never derive paths, shell
// commands or compiler arguments from a project filename or pragma.
function archive(sources, header) {
  const files = [header, ...sources];
  const padded = size => Math.ceil(size / 512) * 512;
  const tar = new Uint8Array(files.reduce((n, file) => n + 512 + padded(file.length), 1024));
  const encoder = new TextEncoder();
  let pos = 0;
  for (const [i, file] of files.entries()) {
    const put = (offset, text) => tar.set(encoder.encode(text), pos + offset);
    put(0, i ? `${i}.c` : 'nimbase.h');
    put(100, '0000644\x000000000\x000000000\x00');
    put(124, file.length.toString(8).padStart(11, '0'));
    put(136, '00000000000');
    put(148, '        0'); // checksum field is spaces during summation
    put(257, 'ustar\x0000');
    const sum = tar.subarray(pos, pos + 512).reduce((a, b) => a + b, 0);
    put(148, sum.toString(8).padStart(6, '0') + '\x00 ');
    tar.set(file, pos + 512);
    pos += 512 + padded(file.length);
  }
  return tar;
}

// This is already a disposable compiler worker. Never attach a network
// backend, a persistent disk, the host filesystem or a microphone.
export async function build({ sources, header }, files, opt, maxBuffer, writeError, display) {
  const cpus = files['smp'] ? 2 : 1;
  const kernel = new Uint8Array(await new Blob([files['kernel'], files['smp'] || '']).arrayBuffer());
  const sound = files['audio.tar'] && {
    onChunk(pcm) { postMessage({ pcm }, [pcm.data.buffer]); },
  };
  const layers = ['linux.tar', 'display.tar', 'audio.tar'].filter(name => files[name]);
  const binary = '/tmp/main';
  const buffer = { encoding: 'buffer', maxBuffer };
  let vm, screen, elf;

  async function boot() {
    vm = await createKernel({ kernel, worker: false, cpus, memoryMiB: 96, shm: !!display, sound });
    if (vm.stats().cpus !== cpus) throw Error(`Linux could not start ${cpus} virtual CPUs.`);
    for (const name of layers) {
      const setup = await vm.exec('tar', ['-xf', '-', '-C', '/'], { input: new Uint8Array(files[name]) });
      if (setup.exitCode !== 0) throw Error(`Cannot install ${name}: ${setup.stderr}`);
    }
  }

  async function stop() {
    screen?.dispose();
    screen = null;
    await vm?.stop();
    vm = null;
  }

  try {
    await boot();
    const unpack = await vm.exec('tar', ['-xf', '-', '-C', '/tmp'], { input: archive(sources, header) });
    if (unpack.exitCode !== 0) throw Error(unpack.stderr);
    const flags = { none: '-O0', size: '-Os', speed: '-O2' };
    const link = await vm.exec('tcc', [flags[opt], '-w', '-I/tmp', '-o', binary,
      ...sources.map((_, i) => `/tmp/${i + 1}.c`), '-lm', '-ldl', '-lpthread'], buffer);
    writeError(link.stderr);
    if (link.exitCode !== 0) {
      await stop();
      return null;
    }
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    stop,
    async run(input, writeOutput, multiple) {
      // Each test has a pristine filesystem and process table. Reuse only
      // the linked binary, copied before any user code has executed.
      if (multiple && !elf) {
        const copy = await vm.exec('cat', [binary], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
        if (copy.exitCode !== 0) throw Error('Cannot copy the Linux executable.');
        elf = copy.stdout;
      }
      if (elf) {
        await stop();
        await boot();
        const copy = await vm.exec('sh', ['-c', 'cat >/tmp/main && chmod +x /tmp/main'], { input: elf });
        if (copy.exitCode !== 0) throw Error(copy.stderr);
      }
      if (display) screen = await display(vm, files['wland']);
      const result = await vm.exec(binary, [], { ...buffer, input, env: screen?.env });
      writeOutput(result.stdout);
      writeError(result.stderr);
      return result.exitCode ?? (128 + (result.signal || 0));
    },
  };
}
