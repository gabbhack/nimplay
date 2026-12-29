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
