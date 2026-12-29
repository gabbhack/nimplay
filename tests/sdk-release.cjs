const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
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

// Build every combination away from the unsigned candidate served by the browser tests.
function checkBases(temp, sign, ring, opts) {
  const script = `import pathlib, sys
sys.path.insert(0, "tools")
import build_sdk
build_sdk.BUILD = pathlib.Path(sys.argv.pop(1))
build_sdk.main()`;
  const version = '0.1.2';
  const base = 'https://static.example.org/docs/';
  const args = ['--version', version, '--public-base', base];
  const build = (...options) => execFileSync('python3', ['-c', script, temp, ...args, ...options], opts);
  for (const option of ['--public-base', '--artifact-base', '--playground-base']) {
    for (const url of [
      '',
      'http://example.org/artifacts/sha256/',
      'https://user@example.org/artifacts/sha256/',
      'https://example.org/../artifacts/sha256/',
      'https://example.org/artifacts/sha256/?q=/',
      'https://example.org/artifacts/sha256/#/',
      'https://example.org/artifacts/sha256',
    ]) {
      assert.throws(() => build(option, url), /canonical HTTPS/);
    }
  }
  assert.throws(() => build('--artifact-base', 'https://example.org/'), /artifacts\/sha256/);
  const root = join(temp, 'sdk-site');
  const dir = join(root, 'sdk', version);
  const sums = join(dir, 'SHA256SUMS');
  const verify = (...options) =>
    execFileSync('python3', ['tools/release_sdk.py', root, '--keyring', ring, ...args, ...options], opts);
  for (const artifacts of [null, 'https://cdn.example.org/nim/artifacts/sha256/']) {
    for (const editor of [null, 'https://editor.example.org/playground/']) {
      const flags = [];
      if (artifacts) flags.push('--artifact-base', artifacts);
      if (editor) flags.push('--playground-base', editor);
      build(...flags);
      sign(sums);
      verify(...flags);
      if (flags.length) assert.throws(() => verify(), /Unexpected SDK/);
      const info = JSON.parse(readFileSync(join(dir, 'release.json')));
      assert.equal(info.schema, 2);
      assert.equal(info.publicBase, base);
      assert.equal(info.artifactBase, artifacts ?? base + 'artifacts/sha256/');
      assert.equal(info.playgroundBase, editor ?? base);
      assert.equal(info.embed.defaultVersion, info.nimVersions[0]);
      assert.ok(readFileSync(join(dir, 'nimplay-embed.min.js'), 'utf8').includes(info.playgroundBase));
      for (const [name, snippet, demo, details] of [
        ['nimplay.min.js', 'snippet.txt', 'index.html', info],
        ['nimplay-embed.min.js', 'embed-snippet.txt', 'embed.html', info.embed],
      ]) {
        const tag = readFileSync(join(dir, snippet), 'utf8');
        const html = readFileSync(join(dir, demo), 'utf8');
        const data = readFileSync(join(dir, name));
        assert.equal(details.url, base + 'sdk/' + version + '/' + name);
        assert.equal(details.integrity, 'sha384-' + createHash('sha384').update(data).digest('base64'));
        assert.equal(details.size, data.length);
        assert.ok(tag.includes('src="' + details.url + '"'));
        assert.ok(tag.includes('integrity="' + details.integrity + '"'));
        assert.equal(tag.match(/data-artifacts="([^"]+)"/)?.[1] ?? null, artifacts);
        assert.ok(html.includes('src="./' + name + '"'));
        assert.ok(
          html.includes(
            'connect-src ' + (details === info ? '' : "'self' ") + new URL(info.artifactBase).origin + ';',
          ),
        );
        if (artifacts) {
          const portable = readFileSync(join(dir, 'portable-' + snippet), 'utf8');
          const mirror = readFileSync(
            join(dir, demo === 'index.html' ? 'portable.html' : 'portable-embed.html'),
            'utf8',
          );
          assert.ok(portable.includes('src="./sdk/' + version + '/' + name + '"'));
          assert.ok(portable.includes('integrity="' + details.integrity + '"'));
          assert.ok(mirror.includes("connect-src 'self';"));
          assert.ok(!mirror.includes('data-artifacts=') && !portable.includes('data-artifacts='));
        }
      }
      if (!editor && !artifacts) {
        // Model the original SDK-only release format for the first version upgrade.
        for (const file of ['nimplay-embed.min.js', 'embed-snippet.txt', 'embed.html'])
          rmSync(join(dir, file));
        for (const key of ['schema', 'embed', 'catalog', 'publicBase', 'playgroundBase', 'artifactBase'])
          delete info[key];
        writeFileSync(join(dir, 'release.json'), JSON.stringify(info));
        updateChecksums(root, sums, readFileSync(sums, 'utf8'), sign);
        verify();
      }
    }
  }
}

function updateChecksums(tree, sums, original, sign) {
  let manifest = '';
  for (const line of original.trimEnd().split('\n')) {
    const path = line.slice(66);
    const file = join(tree, path);
    if (!existsSync(file)) continue;
    const digest = path.startsWith('sdk/')
      ? createHash('sha256').update(readFileSync(file)).digest('hex')
      : line.slice(0, 64);
    manifest += digest + '  ' + path + '\n';
  }
  writeFileSync(sums, manifest);
  sign(sums);
}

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
  const info = JSON.parse(readFileSync(join(site, relative, 'release.json')));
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
        '--artifact-base',
        info.artifactBase,
        '--playground-base',
        info.playgroundBase,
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
    const sign = (file = sums) =>
      gpg('--yes', '--local-user', 'first@example.invalid', '--detach-sign', file);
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
    const manifest = readFileSync(sums, 'utf8');
    // A valid signature alone cannot establish that the package is complete.
    for (const path of [
      'nimplay.min.d.ts',
      'nimplay-embed.min.js',
      'embed-snippet.txt',
      'embed.html',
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
      updateChecksums(tree, sums, manifest, sign);
      assert.throws(install, /Missing required SDK file/);
      writeFileSync(file, data);
    }
    for (const path of ['snippet.txt', 'index.html', 'example.js', 'embed-snippet.txt', 'embed.html']) {
      const file = join(dir, path);
      const data = readFileSync(file);
      writeFileSync(file, data.subarray(1));
      updateChecksums(tree, sums, manifest, sign);
      assert.throws(install, /Unexpected SDK example/);
      writeFileSync(file, data);
    }
    const metadata = join(dir, 'release.json');
    const original = readFileSync(metadata);
    const partial = structuredClone(info);
    const item = partial.artifacts.find((item) => item.path.endsWith('/wasi.js'));
    const missing = join(tree, item.path);
    const bytes = readFileSync(missing);
    rmSync(missing);
    partial.artifacts = partial.artifacts.filter((entry) => entry !== item);
    writeFileSync(metadata, JSON.stringify(partial));
    updateChecksums(tree, sums, manifest, sign);
    assert.throws(install, /Unexpected SDK release manifest/);
    for (const entry of partial.catalog) delete entry.files['wasi.js'];
    writeFileSync(metadata, JSON.stringify(partial));
    updateChecksums(tree, sums, manifest, sign);
    assert.throws(install, /Invalid SDK catalog/);
    writeFileSync(metadata, original);
    writeFileSync(missing, bytes);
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
    checkBases(temp, sign, ring, opts);
  } finally {
    execFileSync('gpgconf', ['--kill', 'gpg-agent'], opts);
    rmSync(temp, { recursive: true, force: true });
  }
};
