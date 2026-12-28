const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

const consumer = `
  const client: NimPlay.Nim = NimPlay.createNim({ version: '2.4.4' });
  const result: Promise<NimPlay.RunResult> = client.run('echo 42', {
    stdin: undefined, signal: undefined, onProgress: undefined
  });
  const failure: NimPlay.NimPlayError = new NimPlay.NimPlayError('INTEGRITY', 'test');
  const errorName: 'NimPlayError' = failure.name;
  // @ts-expect-error The public API only accepts WASI runs.
  client.run('', { linux: true });
`;

module.exports = function testTypes(dir) {
  // Loading the classic script alone needs neither a DOM nor a worker.
  const globals = {};
  runInNewContext(readFileSync(join(dir, 'nimplay.min.js'), 'utf8'), globals);
  assert.deepEqual(Object.keys(globals), ['NimPlay']);
  const { NimPlay } = globals;
  assert.deepEqual(Object.keys(NimPlay).sort(), ['NimPlayError', 'createNim']);
  assert.throws(
    () => NimPlay.createNim({ version: 'devel' }),
    (err) =>
      err instanceof NimPlay.NimPlayError && err.name === 'NimPlayError' && err.code === 'INVALID_ARGUMENT',
  );
  NimPlay.createNim({ version: '2.4.4' }).dispose();

  // Isolate consumers from the repo's TS config, source files and ambient types.
  const cwd = mkdtempSync(join(tmpdir(), 'nimplay-types-'));
  try {
    const types = 'nimplay.min.d.ts';
    copyFileSync(join(dir, types), join(cwd, types));
    writeFileSync(join(cwd, 'classic.ts'), consumer);
    writeFileSync(join(cwd, 'module.ts'), 'export {};\n' + consumer);
    writeFileSync(
      join(cwd, 'window.ts'),
      `
      const missing: typeof window.NimPlay = undefined;
      // @ts-expect-error SRI failure can leave the script unavailable.
      window.NimPlay.createNim({ version: '2.4.4' });
      if (window.NimPlay) window.NimPlay.createNim({ version: '2.4.4' });
    `,
    );
    writeFileSync(
      join(cwd, 'bad-import.ts'),
      `
      // @ts-expect-error A classic script has no module exports.
      import { createNim } from './nimplay.min.js';
    `,
    );
    execFileSync(
      process.execPath,
      [
        require.resolve('typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--exactOptionalPropertyTypes',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        '--target',
        'ESNext',
        types,
        'classic.ts',
        'module.ts',
        'window.ts',
        'bad-import.ts',
      ],
      { cwd, stdio: 'inherit' },
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};
