const { before } = require('node:test');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test, assert } = require('./fixtures.cjs');
const { embed, current } = require('./sdk-fixtures.cjs');

const source = `proc fail() {.importc: "__builtin_trap", nodecl.}
let line = stdin.readAll()
case line
of "loop":
  while true: discard
of "error":
  stderr.write "failure"
  quit(7)
of "trap": fail()
of "bytes": stdout.write char(255)
of "overflow":
  for i in 0..262144: stdout.write 'x'
else: stdout.write "[" & line & "]"
`;
const block =
  '<pre data-nim-example="hello"><code class="language-nim">' +
  source.replaceAll('&', '&amp;') +
  '</code></pre>';
const live = block.replace(' data-nim-example="hello"', '');
const hash = (data) => createHash('sha256').update(data).digest('hex');
const spec = {
  id: 'hello',
  source: 'main.nim',
  nimVersion: current.info.embed.defaultVersion,
  html: 'article.html',
};
const button = (parent, name = 'Run') => parent.getByRole('button', { name, exact: true });
const status = (parent, pattern) =>
  parent.getByRole('status').filter({ hasText: pattern }).waitFor({ timeout: 45000 });
const input = (parent) => parent.getByLabel('Standard input');
let program, index, entry;

// One deterministic program covers every input mode in a fresh runtime.
before(async () => {
  const { precompile } = await import('../tools/precompile.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'nimplay-article-'));
  const manifest = join(dir, 'input.json');
  const output = join(dir, 'examples');
  try {
    writeFileSync(manifest, JSON.stringify([spec]));
    writeFileSync(join(dir, spec.source), source);
    writeFileSync(join(dir, spec.html), block);
    const { indexSha256 } = await precompile(manifest, output);
    index = readFileSync(join(output, indexSha256 + '.json'));
    [entry] = JSON.parse(index).examples;
    program = readFileSync(join(output, entry.wasmSha256 + '.wasm'));
    assert.equal(hash(program), entry.wasmSha256);
    assert.ok(readFileSync(join(output, 'snippet.txt'), 'utf8').includes(pin(index)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function pin(data) {
  return `data-examples="/examples/" data-index-sha256="${hash(data)}" data-index-bytes="${data.length}"`;
}

async function setup(t, body = block, options = {}) {
  const files = new Map();
  const requests = [];
  const request = (req, res) => {
    requests.push({ url: req.url, headers: req.headers, method: req.method });
    const bytes = files.get(req.url);
    if (!bytes) return res.writeHead(404).end();
    res.setHeader('Content-Type', req.url.endsWith('.json') ? 'application/json' : 'application/wasm');
    if (typeof bytes === 'function') return bytes(res);
    res.end(bytes);
  };
  const page = await embed(t, body, { attrs: pin(index), examples: request, ...options });
  const indexURL = '/examples/' + hash(index) + '.json';
  const wasmURL = '/examples/' + entry.wasmSha256 + '.wasm';
  files.set(indexURL, index);
  files.set(wasmURL, program);
  t.after(() => {
    for (const { headers, method, url } of requests) {
      assert.equal(method, 'GET');
      assert.equal(headers.cookie, undefined, url);
      assert.equal(headers.referer, undefined, url);
      assert.match(url, /^\/examples\/[0-9a-f]{64}\.(json|wasm)$/);
    }
  });
  assert.equal(page.seen.length, 1);
  assert.equal(requests.length, 0);
  assert.equal(page.workers.length, 0);
  return { ...page, files, requests, indexURL, wasmURL };
}

async function run(scope, stdin, action = 'Run') {
  await input(scope).fill(stdin);
  await button(scope, action).click();
  await status(scope, /^(Finished|Failed)/);
  return {
    stdout: await scope.locator('[part=stdout]').textContent(),
    stderr: await scope.locator('[part=stderr]').textContent(),
    status: await scope.getByRole('status').textContent(),
  };
}

test('Prepared: changing input and Reset use only the pinned index and program until a code edit runs', async (t) => {
  const { page, seen, requests, indexURL, wasmURL, workers } = await setup(t);
  const started = performance.now();
  assert.equal((await run(page, 'Привет 🎉\n')).stdout, '[Привет 🎉\n]');
  const first = performance.now();
  assert.equal((await run(page, 'again')).stdout, '[again]');
  t.diagnostic(
    'Loopback index ' +
      index.length +
      ' B and WASM ' +
      program.length +
      ' B, first ' +
      Math.round(first - started) +
      ' ms, repeat ' +
      Math.round(performance.now() - first) +
      ' ms including browser automation',
  );
  assert.equal(workers.length, 2);
  assert.deepEqual(
    requests.map((r) => r.url),
    [indexURL, wasmURL],
  );
  assert.equal(seen.length, 1);
  await button(page, 'Edit').click();
  await page.getByLabel('Source').fill('echo 13');
  assert.equal(await button(page, 'Compile and run').isVisible(), true);
  assert.match(await page.textContent('[part=version]'), /MB/);
  assert.equal(seen.length, 1);
  await button(page, 'Reset').click();
  assert.equal((await run(page, '')).stdout, '[]');
  assert.equal(seen.length, 1);
  await button(page, 'Edit').click();
  await page.getByLabel('Source').fill('echo 13');
  assert.equal((await run(page, '', 'Compile and run')).stdout, '13\n');
  assert.equal(seen.length, 9);
  await page.getByLabel('Source').fill(source);
  assert.equal((await run(page, 'return')).stdout, '[return]');
  assert.equal(requests.length, 2);
  assert.equal(seen.length, 9);
});

test('Prepared: the 16 MiB program cache evicts old bytes but keeps the index and recently used code', async (t) => {
  function padded(marker) {
    // WASM custom section, 8 MiB payload (unsigned LEB128), empty name.
    const section = Buffer.alloc(8 * 1024 * 1024);
    section[1] = marker;
    return Buffer.concat([program, Buffer.from([0, 0x80, 0x80, 0x80, 4]), section]);
  }
  const programs = [program, padded(1), padded(2)];
  const examples = programs.map((bytes, i) => ({
    ...entry,
    id: 'example' + i,
    wasmSha256: hash(bytes),
    wasmBytes: bytes.length,
  }));
  examples.push({ ...entry, id: 'wrong-size', wasmBytes: program.length + 1 });
  const data = Buffer.from(JSON.stringify({ schema: 1, examples }));
  const body = examples.map(({ id }) => block.replace('hello', id)).join('');
  const { page, files, requests, seen } = await setup(t, body, { attrs: pin(data) });
  const indexURL = '/examples/' + hash(data) + '.json';
  const urls = examples.map(({ wasmSha256 }) => '/examples/' + wasmSha256 + '.wasm');
  files.set(indexURL, data);
  programs.forEach((bytes, i) => files.set(urls[i], bytes));
  const controls = page.locator('nim-play-controls');
  // Either large program fits alongside the small one. Both large programs cannot fit.
  for (const i of [0, 1, 0, 2, 0, 1]) {
    assert.equal((await run(controls.nth(i), String(i))).stdout, '[' + i + ']');
  }
  // A cache hit must still validate each ID's expected byte length.
  await button(controls.last()).click();
  await status(controls.last(), /prepared program/i);
  assert.deepEqual(
    requests.map((r) => r.url),
    [indexURL, urls[0], urls[1], urls[2], urls[1]],
  );
  assert.equal(seen.length, 1);
});

test('Prepared: live and fresh WASI instances agree on output, errors, byte escaping and limits', async (t) => {
  const { page, seen, requests } = await setup(t, block + live);
  const controls = page.locator('nim-play-controls');
  const prepared = controls.first(),
    ordinary = controls.last();
  const inputs = ['', 'hello', 'Привет 🎉\n', 'error', 'trap', 'bytes', 'overflow'];
  const results = [];
  for (const stdin of inputs) results.push(await run(prepared, stdin));
  assert.equal(seen.length, 1);
  assert.equal(requests.length, 2);
  assert.match(results[3].status, /Exit code 7/);
  assert.match(results[4].status, /Trap/);
  assert.match(results[5].stdout, /\\xFF/);
  assert.match(results[6].status, /truncated/);
  for (const [i, stdin] of inputs.entries()) assert.deepEqual(await run(ordinary, stdin), results[i], stdin);
  assert.equal(seen.length, 9);
  assert.equal(requests.length, 2);
});

test('Prepared: stale HTML, tampered index or program, wrong toolchain and redirects cannot trigger compilation', async (t) => {
  const { page, files, workers, policy, open, seen, wasmURL, requests } = await setup(t);
  const redirect = (res) => res.writeHead(302, { Location: '/wrong-target' }).end();
  const corrupt = (bytes) => {
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    return changed;
  };
  const modified = (override) =>
    Buffer.from(JSON.stringify({ schema: 1, examples: [{ ...entry, ...override }] }));
  for (const [pinned, body, programBytes, indexBytes] of [
    [index, block.replace('hello', 'absent')],
    [index, block.replace('\n</code>', '</code>')],
    [modified({ sourceSha256: hash('wrong') })],
    [modified({ toolchainSha256: hash('wrong') })],
    [modified({ nimVersion: '99.99.99' })],
    [modified({ abi: 'unknown' })],
    [modified({ url: '/wrong-target' })],
    [modified({ wasmBytes: program.length - 1 })],
    [modified({ wasmBytes: program.length + 1 })],
    [index, block, program, corrupt(index)],
    [index, block, program, Buffer.concat([index, Buffer.from(' ')])],
    [index, block, program, redirect],
    [index, block, redirect],
    [index, block, corrupt(program)],
  ]) {
    const url = '/examples/' + hash(pinned) + '.json';
    files.set(url, indexBytes ?? pinned);
    files.set(wasmURL, programBytes ?? program);
    policy.attrs = pin(pinned);
    policy.body = body ?? block;
    await open();
    await button(page).click();
    await status(page, /prepared program/i);
    assert.equal(workers.length, 0);
    assert.equal(await page.textContent('[part=stdout]'), '');
    assert.equal(requests.filter((req) => req.url.endsWith('.json')).at(-1).url, url);
  }
  assert.ok(seen.every((req) => req.url.endsWith('nimplay-embed.min.js')));
  files.set(wasmURL, program);
  assert.equal((await run(page, 'retry')).stdout, '[retry]');
  assert.equal(workers.length, 1);
});

test('Prepared: the worker checks the pinned digest again after delivery', async (t) => {
  const { page, workers, seen } = await setup(t);
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.type === 'prepared') {
        // A custom section changes the digest while preserving a valid program.
        const suffix = new Uint8Array([0, 1, 0]);
        message.program = new Blob([message.program, suffix], { type: 'application/wasm' });
        window.sentBytes = message.program.size;
      }
      send.call(this, message, ...args);
    };
  });
  await button(page).click();
  await status(page, /prepared program|Exit code/i);
  assert.equal(await page.evaluate(() => window.sentBytes), program.length + 3);
  assert.match(await page.getByRole('status').textContent(), /prepared program/i);
  assert.equal(await page.textContent('[part=stdout]'), '');
  assert.equal(workers.length, 1);
  assert.equal(seen.length, 1);
});

test('Prepared: a correctly hashed module with Start is rejected before instantiation', async (t) => {
  const { page, files, workers, policy, open, seen } = await setup(t);
  const tools = await require('wabt')();
  const wasm = tools.parseWat(
    'start.wat',
    '(module (memory (export "memory") 1 2) (func $main (export "_start")) (start $main))',
  );
  const bytes = Buffer.from(wasm.toBinary({}).buffer);
  wasm.destroy();
  assert.ok(WebAssembly.validate(bytes));
  const wasmSha256 = hash(bytes);
  const data = Buffer.from(
    JSON.stringify({ schema: 1, examples: [{ ...entry, wasmSha256, wasmBytes: bytes.length }] }),
  );
  files.set('/examples/' + hash(data) + '.json', data);
  files.set('/examples/' + wasmSha256 + '.wasm', bytes);
  policy.attrs = pin(data);
  await open();
  await button(page).click();
  await status(page, /prepared program/i);
  assert.equal(workers.length, 1);
  assert.equal(seen.length, 2);
  assert.equal(await page.textContent('[part=stdout]'), '');
});

test('Prepared: Stop releases a consumer during a shared fetch and the second reader runs independently', async (t) => {
  const { page, files, wasmURL, seen, requests } = await setup(t, block.repeat(2));
  const controls = page.locator('nim-play-controls');
  const a = controls.first(),
    b = controls.last();
  const held = Promise.withResolvers();
  files.set(wasmURL, (res) => held.resolve(() => res.end(program)));
  await button(a).click();
  await status(a, /Loading/);
  await button(b).click();
  await status(b, /Loading/);
  const release = await held.promise;
  await button(a, 'Stop').click();
  await button(a).waitFor();
  await status(a, /Stopped/);
  release();
  await status(b, /Exit code 0/);
  assert.equal((await run(a, 'retry')).stdout, '[retry]');
  assert.equal(seen.length, 1);
  assert.equal(requests.length, 2);
});

for (const first of ['live', 'prepared']) {
  test('Prepared: same-task clicks preserve FIFO with ' + first + ' first', async (t) => {
    const { page, indexURL } = await setup(t, live + block, { memory: 4 });
    const requested = page.waitForRequest(/\/examples\/|\/artifacts\/sha256\//);
    await page.locator('nim-play-controls [part=run]').evaluateAll(([live, prepared], first) => {
      const pair = first === 'live' ? [live, prepared] : [prepared, live];
      for (const button of pair) button.click();
    }, first);
    const path = new URL((await requested).url()).pathname;
    if (first === 'live') assert.match(path, /\/artifacts\/sha256\//);
    else assert.equal(path, indexURL);
    await page.getByRole('status').filter({ hasText: 'Exit code 0' }).nth(1).waitFor({ timeout: 45000 });
  });
}

test('Prepared: one low-memory slot covers both paths, Stop terminates the worker and allows retry', async (t) => {
  const { page, seen, requests } = await setup(t, block + live, { memory: 4 });
  const controls = page.locator('nim-play-controls');
  const a = controls.first(),
    b = controls.last();
  await input(a).fill('loop');
  await button(a).click();
  await status(a, /Running/);
  const closed = page.workers().at(-1).waitForEvent('close');
  await button(b).click();
  await status(b, /Queued/);
  assert.equal(seen.length, 1);
  await button(a, 'Stop').click();
  await closed;
  await status(b, /Exit code 0/);
  assert.equal(seen.length, 9);
  assert.equal((await run(a, 'retry')).stdout, '[retry]');
  assert.equal(requests.length, 2);
});

test('Prepared: incomplete pins and foreign directories leave ordinary examples alone', async (t) => {
  const { page, open, seen, policy, requests } = await setup(t, block + live);
  for (const attrs of [
    'data-examples="/examples/"',
    pin(index).replace('/examples/', '//invalid.example/'),
  ]) {
    policy.attrs = attrs;
    await open();
    const controls = page.locator('nim-play-controls');
    await status(controls.first(), /missing prepared/i);
    assert.equal(await button(controls.first()).count(), 0);
    assert.equal(await button(controls.last()).count(), 1);
    assert.equal(await page.locator('pre').first().isVisible(), true);
  }
  assert.equal(requests.length, 0);
  assert.equal(seen.length, 3);
});

test('Prepared: deadline during fetch and execution releases the slot and the worker', async (t) => {
  const { page, files, wasmURL, seen } = await setup(t, block, { clock: true, memory: 4 });
  const held = Promise.withResolvers();
  files.set(wasmURL, (res) => held.resolve(() => res.end(program)));
  await button(page).click();
  const release = await held.promise;
  await page.clock.fastForward(180000);
  await status(page, /timed out/);
  release();
  assert.equal(page.workers().length, 0);
  files.set(wasmURL, program);
  await input(page).fill('loop');
  await button(page).click();
  await status(page, /Running/);
  const closed = page.workers().at(-1).waitForEvent('close');
  await page.clock.fastForward(30000);
  await status(page, /timed out/);
  await closed;
  assert.equal((await run(page, 'retry')).stdout, '[retry]');
  assert.equal(seen.length, 1);
});

test('Prepared: an HTTP error cancels the unread response body', async (t) => {
  const { page, files, indexURL, workers } = await setup(t);
  let stream;
  files.set(indexURL, (res) => {
    stream = res;
    res.writeHead(404);
    res.write('missing');
  });
  await button(page).click();
  await status(page, /prepared program/i);
  if (!stream.destroyed) await once(stream, 'close', { signal: AbortSignal.timeout(3000) });
  assert.equal(workers.length, 0);
});

for (const stage of ['source', 'toolchain']) {
  test('Prepared: release the slot during a pending ' + stage + ' digest', async (t) => {
    const { page, workers, requests } = await setup(t, block, { memory: 4, clock: true });
    await page.evaluate((stage) => {
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      let calls = 0;
      // The first digest verifies the index, then the source and toolchain are checked.
      crypto.subtle.digest = async (...args) => {
        if (++calls === (stage === 'source' ? 2 : 3))
          await new Promise((resolve) => {
            window.releaseDigest = resolve;
          });
        return digest(...args);
      };
    }, stage);
    await button(page).click();
    await page.waitForFunction(() => window.releaseDigest !== undefined);
    if (stage === 'source') await button(page, 'Stop').click();
    else await page.clock.fastForward(180000);
    await button(page).waitFor({ timeout: 3000 });
    await status(page, stage === 'source' ? /Stopped/ : /timed out/);
    assert.equal(requests.length, 1);
    assert.equal((await run(page, 'retry')).stdout, '[retry]');
    await page.evaluate(() => window.releaseDigest());
    assert.equal(workers.length, 1);
  });
}
