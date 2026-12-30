const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  symlinkSync,
  existsSync,
} = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');

const sha = (data) => createHash('sha256').update(data).digest('hex');
const spec = { id: 'hello', source: 'hello.nim', nimVersion: '2.4.4', html: 'index.html' };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'nimplay-precompile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = join(root, 'input.json');
  const output = join(root, 'programs');
  const write = (
    entries,
    src,
    html = typeof src === 'string'
      ? '<pre data-nim-example="hello"><code class="language-nim">' + src + '</code></pre>'
      : '',
  ) => {
    writeFileSync(manifest, JSON.stringify(entries));
    writeFileSync(join(root, spec.source), src);
    writeFileSync(join(root, spec.html), html);
  };
  return {
    root,
    output,
    write,
    build: async () => (await import('../tools/precompile.mjs')).precompile(manifest, output),
  };
}

test('Prepared build: validates local files and options before opening Chromium', async (t) => {
  const { root, output, write, build } = fixture(t);
  symlinkSync(__filename, join(root, 'link.nim'));
  for (const bad of [
    { flags: '--run' },
    { id: '../escape' },
    { source: 'link.nim' },
    { html: '../outside' },
    { source: 'https://example.org/a.nim' },
    { nimVersion: 'latest' },
    { nimVersion: '99.0.0' },
  ]) {
    write([{ ...spec, ...bad }], 'echo 42');
    await assert.rejects(build);
  }
  write([spec, spec], 'echo 42');
  await assert.rejects(build, /Duplicate/);
  write([spec], Buffer.from([255]));
  await assert.rejects(build, /UTF-8|utf-8/);
  assert.equal(existsSync(output), false);
});

test('Prepared build: examples sharing an article decode its canonical file once', async (t) => {
  const { root, output, write, build } = fixture(t);
  symlinkSync(spec.html, join(root, 'alias.html'));
  const other = { ...spec, id: 'another', html: 'alias.html' };
  const html = [spec, other]
    .map(({ id }) => '<pre data-nim-example="' + id + '" class="lang-nim"><code>echo 42</code></pre>')
    .join('\n');
  write([spec, other], 'echo 42', html);
  let reads = 0;
  const decode = TextDecoder.prototype.decode;
  t.mock.method(TextDecoder.prototype, 'decode', function (...args) {
    const text = decode.apply(this, args);
    if (text === html) reads++;
    return text;
  });
  const { indexSha256 } = await build();
  assert.equal(reads, 1);
  const index = JSON.parse(readFileSync(join(output, indexSha256 + '.json')));
  assert.deepEqual(
    index.examples.map((e) => e.id),
    ['another', 'hello'],
  );
});

test('Prepared build: every runnable marker must match the shared index', async (t) => {
  const { root, output, write, build } = fixture(t);
  const hello = '<pre data-nim-example="hello"><code class="lang-nim">echo 42</code></pre>';
  const other = hello.replace('hello', 'other');
  write([spec], 'echo 42', hello + other);
  await assert.rejects(build, /other.*manifest/i);
  assert.equal(existsSync(output), false);

  const entries = [spec, { ...spec, id: 'other', html: 'other.html' }];
  writeFileSync(join(root, 'other.html'), other);
  write(entries, 'echo 42', hello + other.replace('42', '43'));
  await assert.rejects(build, /other.*mismatch/i);
  assert.equal(existsSync(output), false);

  write([spec], 'echo 42', hello.replace('42', '<noscript>fallback</noscript>42'));
  await assert.rejects(build, /hello.*mismatch/i);

  const ignored = hello.replace('hello', 'skip');
  const fallback = '<noscript>' + hello.replace('hello', 'fallback') + '</noscript>';
  const wrapper = '<div class="language-nim">' + hello + fallback + '</div>';
  write(entries, 'echo 42', wrapper + other + '<div data-nimplay-ignore>' + ignored + '</div>');
  await build();
});

test('Prepared build: exact final source, no compile-time output, warnings, quits or changing binaries', async (t) => {
  const { output, write, build } = fixture(t);
  for (const [src, error, html] of [
    [
      'echo 42\n',
      /hello.*mismatch/i,
      '<pre data-nim-example="hello"><code class="language-nim">echo 42</code></pre>',
    ],
    [
      'echo 42',
      /hello.*mismatch/i,
      '<nim-play version="2.2.0"><pre data-nim-example="hello">echo 42</pre></nim-play>',
    ],
    [
      'echo 42',
      /hello.*mismatch/i,
      '<pre data-nimplay-ignore data-nim-example="hello"><code class="lang-nim">echo 42</code></pre>',
    ],
    [
      'echo 42',
      /hello.*mismatch/i,
      '<pre data-nim-example="hello"><code class="lang-nim">echo 42</code></pre>'.repeat(2),
    ],
    ['{.warning: "review fixture".}\necho 1', /review fixture/],
    ['static: echo "author only"\necho 1', /author only/],
    ['static: quit(0)', /without generating|missing|wasm/i],
    ['echo CompileTime', /determin/i],
    ['const missing = staticRead("untracked.nim")\necho missing', /untracked.nim/i],
  ]) {
    write([spec], src, html);
    await assert.rejects(build, error);
    assert.equal(existsSync(output), false);
  }
});

test('Prepared build: a renamed Embed script keeps explicit-only discovery and the article default version', async (t) => {
  const { output, write, build } = fixture(t);
  const sdk = 'build/sdk-site/sdk';
  const release = join(sdk, readdirSync(sdk)[0]);
  const { nimVersions: versions, embed } = JSON.parse(readFileSync(join(release, 'release.json')));
  const nimVersion = versions[1] ?? versions[0];
  const trusted = readFileSync(join(release, 'embed-snippet.txt'), 'utf8');
  const configured = trusted
    .replace('<script ', '<script data-auto="false" ')
    .replace(/data-version="[^"]+"/, 'data-version="' + nimVersion + '"');
  const digest = createHash('sha256')
    .update(readFileSync(join(release, 'nimplay-embed.min.js')))
    .digest('base64');
  const renamed = configured
    .replace(/src="[^"]+"/, 'src="/assets/example.0a184f.js?v=1"')
    .replace(/integrity="([^"]+)"/, `integrity=" sha256-${digest}\t$1\n"`);
  const unrelated = `<script src="/other.js" integrity="x${embed.integrity}"></script>`;
  write(
    [{ ...spec, nimVersion }],
    'echo 42',
    unrelated +
      renamed +
      '<nim-play><pre data-nim-example="hello">echo 42</pre></nim-play>' +
      '<pre data-nim-example="static"><code class="lang-nim">echo 43</code></pre>',
  );
  await build();
  const snippet = readFileSync(join(output, 'snippet.txt'), 'utf8');
  assert.equal(snippet.replace(/ data-(?:examples|index-sha256|index-bytes)="[^"]+"/g, ''), configured);
  assert.ok(readFileSync(join(output, 'examples.html'), 'utf8').includes(snippet));
});

test('Prepared build: reject ambiguous or invalid article defaults for a shared tag', async (t) => {
  const { root, output, write, build } = fixture(t);
  const tag = '<script src="/nimplay-embed.min.js"></script>';
  const pre = '<nim-play version="2.4.4"><pre data-nim-example="hello">echo 42</pre></nim-play>';
  for (const invalid of [
    tag + tag,
    tag + '<script src="  /nimplay-embed.min.js  "></script>',
    tag.replace('<script ', '<script data-auto="maybe" '),
    tag.replace('<script ', '<script data-version="latest" '),
  ]) {
    write([spec], 'echo 42', invalid + pre);
    await assert.rejects(build, /Embed tag/);
  }
  const other = { ...spec, id: 'other', html: 'other.html' };
  write([spec, other], 'echo 42', tag + pre);
  writeFileSync(
    join(root, other.html),
    tag.replace('<script ', '<script data-auto="false" ') + pre.replace('hello', 'other'),
  );
  await assert.rejects(build, /matching data-auto and data-version/);
  assert.equal(existsSync(output), false);
});

test('Prepared build: a reviewed snippet produces a reproducible verified pair and a pinned tag', async (t) => {
  const { output, write, build } = fixture(t);
  const src = 'echo stdin.readLine() # & <\n';
  write(
    [spec],
    src.replaceAll('\n', '\r\n'),
    '<script>throw Error("do not execute")</script><pre data-nim-example="hello"><code class="lang-nim"><span>echo</span> stdin.readLine() # &amp; &lt;\n</code></pre>',
  );
  await build();
  const read = (path) => readFileSync(join(output, path));
  const { indexSha256, indexBytes } = JSON.parse(read('metadata.json'));
  const index = read(indexSha256 + '.json');
  assert.equal(sha(index), indexSha256);
  assert.equal(index.length, indexBytes);
  const {
    examples: [entry],
  } = JSON.parse(index);
  assert.equal(entry.id, 'hello');
  assert.equal(entry.sourceSha256, sha(src));
  const wasm = read(entry.wasmSha256 + '.wasm');
  assert.equal(sha(wasm), entry.wasmSha256);
  assert.equal(wasm.length, entry.wasmBytes);
  assert.ok(WebAssembly.validate(wasm));
  assert.ok(
    read('snippet.txt')
      .toString()
      .includes('data-index-sha256="' + indexSha256 + '"'),
  );
  assert.match(read('examples.html').toString(), /# &amp; &lt;\n<\/code>/);
  assert.equal(readdirSync(output).filter((name) => name.endsWith('.wasm')).length, 1);
});
