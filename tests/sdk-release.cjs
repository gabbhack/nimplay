const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const {
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');

// Sign a disposable copy. No release credentials enter a browser or a CI job.
module.exports = function checkRelease(site, version, base) {
  const temp = mkdtempSync(join(tmpdir(), 'nimplay-gpg-'));
  const opts = { env: { ...process.env, GNUPGHOME: temp }, stdio: 'pipe' };
  const gpg = (...args) => execFileSync('gpg', ['--batch', '--no-options', ...args], opts);
  const tree = join(temp, 'candidate'),
    host = join(temp, 'host');
  const relative = join('sdk', version);
  const dir = join(tree, relative);
  const sums = join(dir, 'SHA256SUMS');
  const ring = join(temp, 'release.gpg');
  const install = (keyring = ring) =>
    execFileSync(
      'python3',
      [
        'tools/release_sdk.py',
        tree,
        '--version',
        version,
        '--public-base',
        base,
        '--keyring',
        keyring,
        '--publish-to',
        host,
      ],
      opts,
    );
  try {
    mkdirSync(host);
    cpSync(site, tree, { recursive: true });
    for (const id of ['first', 'other']) {
      gpg(
        '--pinentry-mode',
        'loopback',
        '--passphrase',
        '',
        '--quick-generate-key',
        id + '@example.invalid',
        'ed25519',
        'sign',
        '1d',
      );
      writeFileSync(join(temp, id + '.gpg'), gpg('--export', id + '@example.invalid'));
    }
    const sign = () => gpg('--yes', '--local-user', 'first@example.invalid', '--detach-sign', sums);
    sign();
    copyFileSync(join(temp, 'other.gpg'), ring);
    assert.throws(install, /gpgv/);
    copyFileSync(join(temp, 'first.gpg'), ring);
    const bundled = join(tree, 'release.gpg');
    copyFileSync(ring, bundled);
    assert.throws(() => install(bundled), /separate trusted SDK keyring/);
    rmSync(bundled);
    for (const path of [
      'SHA256SUMS.sig',
      'SHA256SUMS',
      'snippet.txt',
      'licenses/LICENSE',
      'sources/src/wasi.js',
    ]) {
      const file = join(dir, path);
      const data = readFileSync(file);
      if (path === 'licenses/LICENSE') rmSync(file);
      else writeFileSync(file, data.subarray(1));
      assert.throws(install, /gpgv|signed checksums/);
      writeFileSync(file, data);
    }
    const info = JSON.parse(readFileSync(join(dir, 'release.json')));
    const manifest = readFileSync(sums, 'utf8');
    // A valid signature alone cannot establish that the package is complete.
    for (const path of [
      'nimplay.min.d.ts',
      'index.html',
      'example.js',
      'licenses/LICENSE',
      'licenses/compilers/' + info.nimVersions.at(-1) + '/copying.txt',
      'licenses/compilers/wasi/THIRD-PARTY-NOTICES.md',
      'licenses/compilers/wasi/wasi-libc/LICENSE',
      'sources/src/webnim.nim',
    ]) {
      const file = join(dir, path);
      const data = readFileSync(file);
      rmSync(file);
      const missing = '  ' + join(relative, path);
      writeFileSync(
        sums,
        manifest
          .split('\n')
          .filter((line) => !line.endsWith(missing))
          .join('\n'),
      );
      sign();
      assert.throws(install, /Missing required SDK file/);
      writeFileSync(file, data);
    }
    writeFileSync(sums, manifest);
    sign();

    const first = join(host, info.artifacts[0].path);
    const last = join(host, info.artifacts.at(-1).path);
    const publishedDir = join(host, relative);
    for (const path of [publishedDir, dirname(last), last]) {
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(join(temp, 'missing'), path);
      assert.throws(install, /Conflict/);
      assert.equal(existsSync(first), false);
      rmSync(path);
    }
    mkdirSync(last);
    assert.throws(install, /Conflict/);
    assert.equal(existsSync(first), false);
    rmSync(last, { recursive: true });
    install();
    install();
    const published = join(host, relative, 'nimplay.min.js');
    assert.deepEqual(readFileSync(published), readFileSync(join(dir, 'nimplay.min.js')));
    writeFileSync(published, 'existing');
    assert.throws(install, /Immutable version/);
    assert.equal(readFileSync(published, 'utf8'), 'existing');
  } finally {
    execFileSync('gpgconf', ['--kill', 'gpg-agent'], opts);
    rmSync(temp, { recursive: true, force: true });
  }
};
