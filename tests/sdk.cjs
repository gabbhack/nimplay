// Exercise the published bytes as an unrelated site, without the editor's service worker.
const { createHash } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { join, resolve, basename } = require('node:path');
const helpers = require('./fixtures.cjs');
const { assert, test, listen } = helpers;
const site = resolve('build/sdk-site');
function release(root) {
  const versions = readdirSync(join(root, 'sdk'));
  assert.equal(versions.length, 1);
  const dir = join(root, 'sdk', versions[0]);
  const info = JSON.parse(readFileSync(join(dir, 'release.json')));
  const path = 'sdk/' + info.version + '/nimplay.min.js';
  const js = readFileSync(join(dir, 'nimplay.min.js'));
  const snippet = readFileSync(join(dir, 'snippet.txt'), 'utf8');
  assert.equal(info.version, versions[0]);
  assert.ok(info.url.endsWith('/' + path));
  assert.equal(info.integrity, 'sha384-' + createHash('sha384').update(js).digest('base64'));
  assert.equal(info.size, js.length);
  assert.ok(snippet.includes('integrity="' + info.integrity + '"'));
  return { root, dir, path, js, snippet, info };
}
const current = release(site);
const { info, dir } = current;
const version = info.nimVersions[0];

async function setup(t, options = {}) {
  const seen = [],
    errors = [],
    workers = [];
  const prefix = options.prefix ?? '/nimplay/';
  const files = new Map(info.artifacts.map(({ path }) => [prefix + path, join(site, path)]));
  const scripts = new Map([[prefix + current.path, current.js]]);
  const assets = prefix + 'sdk/' + info.version + '/';
  const policy = { tag: current, fault: '', file: 'nim.js', ...options };
  const held = Promise.withResolvers();
  const cdn = await listen(t, '127.0.0.1', (req, res) => {
    const url = req.url;
    seen.push({ url, method: req.method, cookie: req.headers.cookie, referer: req.headers.referer });
    const fault = basename(url) === policy.file ? policy.fault : '';
    res.setHeader(
      'Cache-Control',
      policy.immutable && files.has(url) ? 'public, max-age=31536000, immutable' : 'no-store',
    );
    if (fault !== 'cors') res.setHeader('Access-Control-Allow-Origin', '*');
    if (fault === '404') return res.writeHead(404).end();
    if (fault === 'redirect')
      return res.writeHead(policy.immutable ? 301 : 302, { Location: '/unexpected' }).end();
    if (url === assets + 'index.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(readFileSync(join(dir, 'index.html')));
    }
    if (url === assets + 'example.js') {
      res.setHeader('Content-Type', 'text/javascript');
      return res.end(readFileSync(join(dir, 'example.js')));
    }
    if (!files.has(url) && !scripts.has(url)) return res.writeHead(404).end();
    res.setHeader('Content-Type', url.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
    let body = scripts.get(url) || readFileSync(files.get(url));
    if (fault === 'corrupt') {
      body = Buffer.from(body);
      body[0] ^= 1;
    }
    if (fault === 'short') body = body.subarray(1);
    if (fault === 'long') body = Buffer.concat([body, Buffer.alloc(1)]);
    if (fault === 'hold') return held.resolve(() => res.end(body));
    res.end(body);
  });
  // A real socket gives the author a loopback address, including on IPv6 hosts.
  const { address } = await lookup('localhost');
  assert.ok(['::1', '127.0.0.1'].includes(address));
  const author = await listen(t, address, (req, res) => {
    const { tag } = policy;
    if (req.url === '/local.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(tag.js);
    const src = cdn + prefix + tag.path;
    let html = tag.snippet.replace(tag.info.url, src);
    if (policy.local)
      html = html
        .replace(src, '/local.js')
        .replace('<script ', '<script data-artifacts="' + cdn + prefix + 'artifacts/sha256/" ');
    if (policy.namedImage)
      html = '<img name="currentScript" src="/avatar" data-artifacts="' + cdn + '/unrelated/">' + html;
    const rules = [
      "default-src 'none'",
      "frame-src 'none'",
      "base-uri 'none'",
      "script-src 'self' '" +
        tag.info.integrity +
        "'" +
        (policy.noWasm ? '' : " 'wasm-unsafe-eval'") +
        (policy.sriOnly ? ' ' + cdn : ''),
      'worker-src ' + (policy.noBlob ? "'none'" : 'blob:'),
      'connect-src ' + cdn,
    ];
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Content-Security-Policy': rules.join('; '),
      'Cache-Control': 'no-store',
    });
    res.end('<!doctype html><title>Article</title>' + html);
  });
  const context = await helpers.browser.newContext({ serviceWorkers: 'block' });
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
    for (const entry of seen) {
      assert.equal(entry.method, 'GET');
      assert.equal(entry.cookie, undefined);
      assert.equal(entry.referer, undefined, entry.url);
    }
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('worker', (worker) => workers.push(worker.url()));
  if (options.clock) await page.clock.install();
  await page.addInitScript(
    ({ version, memory }) => {
      Object.defineProperty(navigator, 'deviceMemory', { value: memory });
      window.version = version;
      window.createClient = () => window.NimPlay.createNim({ version });
      window.reason = (error) => {
        if (error instanceof window.NimPlay.NimPlayError && error.name === 'NimPlayError') return error.code;
        if (error instanceof DOMException && error.name === 'AbortError') return error.name;
        throw error;
      };
      window.access = [];
      for (const [object, key] of [
        [window, 'BroadcastChannel'],
        [navigator.locks, 'request'],
        [caches, 'open'],
      ]) {
        object[key] = new Proxy(object[key], {
          apply(target, receiver, args) {
            window.access.push(key);
            return Reflect.apply(target, receiver, args);
          },
          construct(target, args) {
            window.access.push(key);
            return Reflect.construct(target, args);
          },
        });
      }
    },
    { version, memory: options.memory ?? 8 },
  );
  const article = author.replace('127.0.0.1', 'localhost') + '/article';
  let visit = 0;
  const open = () => page.goto(article + '?visit=' + ++visit + '#run');
  if (!options.mirror) await open();
  return {
    page,
    seen,
    policy,
    workers,
    files,
    scripts,
    held: held.promise,
    cdn,
    prefix,
    open,
    mirror: cdn + assets + 'index.html',
  };
}

function run(page, source = 'echo 42', stdin = '') {
  return page.evaluate(
    ([source, stdin]) => {
      window.nim ??= window.createClient();
      return window.nim.run(source, { stdin }).catch(window.reason);
    },
    [source, stdin],
  );
}

test('SDK: TypeScript consumers use one global declaration', () => require('./sdk-types.cjs')(dir));

test('SDK: copying the signed snippet and running an unchanged local mirror', async (t) => {
  const { page, mirror, seen } = await setup(t, { mirror: true });
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.goto(mirror);
  const script = page.locator('script[integrity]');
  assert.equal(await script.getAttribute('src'), './nimplay.min.js');
  assert.equal(await script.getAttribute('integrity'), info.integrity);
  assert.equal(await page.textContent('#snippet'), current.snippet);
  await page.click('#copy');
  await page.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), current.snippet);
  await page.click('#run');
  await page.waitForSelector('#run:enabled', { timeout: 45000 });
  assert.equal(await page.textContent('#output'), 'Hello, World!\n');
  const before = seen.length;
  await page.fill('#name', '<b>Zoë</b>');
  await page.click('#run');
  await page.waitForSelector('#run:enabled');
  assert.equal(await page.textContent('#output'), 'Hello, <b>Zoë</b>!\n');
  assert.equal(await page.locator('#output b').count(), 0);
  assert.equal(seen.length, before);
});

test('SDK: anonymous pinned script stays idle until Run and keeps the program local', async (t) => {
  const { page, seen, workers, cdn, files } = await setup(t);
  assert.deepEqual(
    await page.evaluate(() => {
      for (let i = 0; i < 10; i++) window.createClient().dispose();
      return Object.keys(window.NimPlay).sort();
    }),
    ['NimPlayError', 'createNim'],
  );
  assert.equal(
    await page.evaluate(() => window.NimPlay.createNim({ version: '99.99.99' }).run('').catch(window.reason)),
    'VERSION_UNAVAILABLE',
  );
  assert.deepEqual(await page.evaluate(() => window.access), []);
  assert.equal(workers.length, 0);
  assert.equal(page.frames().length, 1);
  assert.equal(seen.length, 1);
  assert.equal(await page.getAttribute('script', 'crossorigin'), 'anonymous');
  assert.equal(await page.getAttribute('script', 'referrerpolicy'), 'no-referrer');
  assert.equal(await page.getAttribute('script', 'integrity'), info.integrity);
  assert.ok((await page.getAttribute('script', 'src')).startsWith(cdn + '/nimplay/sdk/'));
  const result = await run(page, 'echo "private-code-", stdin.readLine()', 'private-input\n');
  assert.equal(result.stdout, 'private-code-private-input\n');
  assert.equal(result.compiled, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.version, version);
  assert.equal(workers.length, 1);
  assert.match(workers[0], /^blob:http:\/\/localhost:/);
  assert.equal(seen.length, 9);
  assert.ok(seen.slice(1).every((req) => files.has(req.url)));
  assert.deepEqual(
    await page.evaluate(async () => [
      Object.keys(localStorage),
      Object.keys(sessionStorage),
      await indexedDB.databases(),
    ]),
    [[], [], []],
  );
  assert.equal((await run(page)).stdout, '42\n');
  assert.equal(seen.length, 9);
});

for (const fault of ['corrupt', 'cors'])
  test('SDK: script ' + fault + ' blocks the API before execution', async (t) => {
    const { page, seen, workers } = await setup(t, { file: 'nimplay.min.js', fault, sriOnly: true });
    assert.equal(await page.evaluate(() => typeof window.NimPlay), 'undefined');
    assert.equal(seen.length, 1);
    assert.equal(workers.length, 0);
  });

test('SDK: WASM CSP denies compilation before downloads', async (t) => {
  const { page, seen, workers } = await setup(t, { noWasm: true });
  assert.equal(await run(page), 'UNAVAILABLE');
  assert.equal(seen.length, 1);
  assert.equal(workers.length, 0);
  assert.deepEqual(await page.evaluate(() => window.access), []);
});

test('SDK: missing browser APIs and Blob Worker policy reject the call', async (t) => {
  const { page, seen, open } = await setup(t, { noBlob: true });
  await page.evaluate(() => Object.defineProperty(window, 'crypto', { value: undefined }));
  assert.equal(await run(page), 'UNAVAILABLE');
  assert.equal(seen.length, 1);
  await open();
  assert.ok(['UNAVAILABLE', 'WORKER'].includes(await run(page)));
});

test('SDK: component bytes, sizes, redirects, CORS and HTTP errors fail closed', async (t) => {
  const { page, policy, workers, seen } = await setup(t, { prefix: '/' });
  for (const file of new Set(info.artifacts.map((a) => basename(a.path)))) {
    Object.assign(policy, { file, fault: 'corrupt' });
    assert.equal(await run(page), 'INTEGRITY', file);
  }
  policy.file = 'nim.js';
  for (const fault of ['short', 'long', '404', 'redirect', 'cors']) {
    policy.fault = fault;
    assert.equal(await run(page), ['short', 'long'].includes(fault) ? 'INTEGRITY' : 'DOWNLOAD', fault);
  }
  assert.equal(workers.length, 0);
  assert.ok(!seen.some((r) => r.url === '/unexpected'));
  policy.fault = '';
  assert.equal((await run(page)).stdout, '42\n');
});

for (const fault of ['redirect', 'corrupt']) {
  test('SDK: recover from an immutable ' + fault + ' response', async (t) => {
    const { page, policy, seen, workers } = await setup(t, { fault, immutable: true });
    assert.equal(await run(page), fault === 'redirect' ? 'DOWNLOAD' : 'INTEGRITY');
    assert.equal(workers.length, 0);
    if (fault === 'corrupt') {
      await page.evaluate(() => {
        window.nim.dispose();
        window.nim = undefined;
      });
    }
    policy.fault = '';
    assert.equal((await run(page)).stdout, '42\n');
    assert.equal(seen.filter((r) => r.url.endsWith('/nim.js')).length, 2);
    assert.ok(!seen.some((r) => r.url === '/unexpected'));
  });
}

test('SDK: a named image cannot change the compiler directory', async (t) => {
  const { page, seen, files } = await setup(t, { namedImage: true });
  assert.equal(await page.evaluate(() => document.currentScript instanceof HTMLImageElement), true);
  assert.equal((await run(page)).stdout, '42\n');
  assert.ok(seen.slice(1).every(({ url }) => files.has(url)));
});

test('SDK: private cache repair, denied lock and a verified local copy of JS', async (t) => {
  const { page, open, policy, seen, workers } = await setup(t, { local: true });
  await page.evaluate(async () => {
    await (await caches.open('blog')).put('/own', new Response('keep'));
    const request = navigator.locks.request;
    navigator.locks.request = function (...args) {
      if (!args[0].startsWith('nimplay-sdk-v1:')) return request.apply(this, args);
      navigator.locks.request = request;
      throw new DOMException('Denied', 'SecurityError');
    };
  });
  assert.equal(await run(page), 'DOWNLOAD');
  assert.equal(workers.length, 0);
  assert.equal((await run(page)).stdout, '42\n');
  assert.equal(seen.length, 8);
  for (const fault of ['', 'corrupt']) {
    await page.evaluate(async () => {
      const name = (await caches.keys()).find((k) => k.startsWith('nimplay-sdk-v1:'));
      const cache = await caches.open(name);
      const req = (await cache.keys()).find((req) => req.url.endsWith('/nim.js'));
      const old = await (await cache.match(req)).arrayBuffer();
      await cache.put(req, new Response(new Uint8Array(old.byteLength + 1)));
    });
    const start = seen.length;
    policy.fault = fault;
    await open();
    const result = await run(page);
    if (fault) assert.equal(result, 'INTEGRITY');
    else assert.equal(result.stdout, '42\n');
    assert.equal(seen.length - start, 1);
    assert.ok(seen.at(-1).url.endsWith('/nim.js'));
  }
  assert.equal(workers.length, 2);
  assert.equal(
    await page.evaluate(async () => (await (await caches.open('blog')).match('/own')).text()),
    'keep',
  );
});

test('SDK: memory reuse, public results and compiler diagnostics', async (t) => {
  const { page, seen } = await setup(t);
  await page.evaluate(() => {
    caches.open = () => Promise.reject(Error('Storage blocked'));
  });
  const result = await run(page, 'static: echo "build"\nstderr.write "err"\necho 42\nquit(7)');
  assert.equal(result.exitCode, 7);
  assert.match(result.stderr, /build/);
  assert.match(result.stderr, /err/);
  assert.equal(result.stdout, '42\n');
  assert.deepEqual(Object.keys(result).sort(), [
    'compileMs',
    'compiled',
    'diagnostics',
    'escaped',
    'exitCode',
    'runMs',
    'stderr',
    'stdout',
    'truncated',
    'version',
  ]);
  const invalid = await run(page, 'echo "😀", unknownName');
  assert.equal(invalid.compiled, false);
  const diagnostic = invalid.diagnostics.find((d) => d.message.includes('unknownName'));
  assert.deepEqual([diagnostic.file, diagnostic.line, diagnostic.column], ['main.nim', 1, 14]);
  if (version === '2.4.4') {
    for (const extra of ['', '\necho 42']) {
      const early = await run(page, 'static: quit(0)' + extra);
      assert.deepEqual([early.compiled, early.exitCode, early.stdout], [false, 1, '']);
      assert.match(early.stderr, /without generating/);
    }
  }
  assert.equal((await run(page, 'echo 42\nquit(0)')).compiled, true);
  assert.equal((await run(page, 'import std/strutils\necho "x".repeat(262144)')).truncated, true);
  assert.equal((await run(page, 'stdout.write char(255)')).escaped, true);
  const trap = await run(page, 'proc fail() {.importc: "__builtin_trap", nodecl.}\nfail()');
  assert.ok(trap.trap, JSON.stringify(trap));
  assert.equal(seen.length, 9);
});

test('SDK: FIFO, independent abort, Stop inside progress and repeated dispose', async (t) => {
  const { page, workers } = await setup(t, { memory: 4 });
  const result = await page.evaluate(async () => {
    const nim = window.createClient();
    const order = [];
    const ctl = new AbortController();
    const calls = [1, 2, 3].map((n) =>
      nim
        .run('echo ' + n, {
          signal: n === 2 ? ctl.signal : undefined,
          onProgress({ stage }) {
            if (stage === 'starting') order.push(n);
            if (stage === 'downloading' && n === 1) ctl.abort('custom');
            throw Error('host callback');
          },
        })
        .then((r) => r.stdout, window.reason),
    );
    const settled = await Promise.all(calls);
    const stopped = await nim
      .run('while true: discard', {
        onProgress({ stage }) {
          if (stage === 'running') nim.stop();
        },
      })
      .catch(window.reason);
    const again = await nim.run('echo 4');
    const pending = nim.run('echo 5').catch(window.reason);
    nim.dispose();
    nim.dispose();
    return {
      order,
      settled,
      stopped,
      again: again.stdout,
      pending: await pending,
      disposed: await nim.run('').catch(window.reason),
    };
  });
  assert.deepEqual(result, {
    order: [1, 3],
    settled: ['1\n', 'AbortError', '3\n'],
    stopped: 'AbortError',
    again: '4\n',
    pending: 'AbortError',
    disposed: 'DISPOSED',
  });
  assert.equal(workers.length, 4);
});

test('SDK: stopping a consumer leaves the second download alive', async (t) => {
  const { page, held, seen } = await setup(t, { fault: 'hold', memory: 8 });
  await page.evaluate(() => {
    window.clients = [window.createClient(), window.createClient()];
    window.stages = [];
    window.results = window.clients.map((nim, i) =>
      nim
        .run('echo ' + i, {
          onProgress: (p) => {
            window.stages[i] = p.stage;
          },
        })
        .then((r) => r.stdout, window.reason),
    );
  });
  await page.waitForFunction(() => window.stages.filter((s) => s === 'downloading').length === 2);
  await page.evaluate(() => window.clients[0].dispose());
  assert.equal(await page.evaluate(() => window.results[0]), 'AbortError');
  const release = await held;
  release();
  assert.equal(await page.evaluate(() => window.results[1]), '1\n');
  assert.equal(seen.length, 9);
});

test('SDK: client and worker deadlines, protocol errors and cleanup', async (t) => {
  const { page, policy, held } = await setup(t, { fault: 'hold', clock: true });
  await page.evaluate(() => {
    window.nim = window.createClient();
    window.hung = window.nim
      .run('', {
        onProgress: (p) => {
          window.stage = p.stage;
        },
      })
      .catch(window.reason);
  });
  await page.waitForFunction(() => window.stage === 'downloading');
  const release = await held;
  await page.clock.fastForward(90000);
  await page.evaluate(() => {
    window.later = window.nim.run('echo 13', { onProgress: (p) => (window.laterStage = p.stage) });
  });
  await page.waitForFunction(() => window.laterStage === 'downloading');
  await page.clock.fastForward(90000);
  assert.equal(await page.evaluate(() => window.hung), 'TIMEOUT');
  policy.fault = '';
  release();
  assert.equal((await page.evaluate(() => window.later)).stdout, '13\n');
  await page.evaluate(() => {
    window.workerCount = 0;
    window.urls = new Set();
    const create = URL.createObjectURL,
      revoke = URL.revokeObjectURL;
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      window.urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      window.urls.delete(url);
      revoke(url);
    };
    window.NativeWorker = Worker;
    window.Worker = class extends EventTarget {
      constructor() {
        super();
        window.workerCount++;
      }
      postMessage({ payload }) {
        if ('nim.js' in payload.files || 'wasi.js' in payload.files) throw Error('Repeated script');
        window.submitted = true;
        switch (window.workerResponse) {
          case 'deserialize':
            return this.onmessageerror();
          case 'error':
            return this.onerror(new Event('error'));
          case 'bad':
            return this.onmessage({ data: { type: 'result', version: 99 } });
        }
      }
      terminate() {
        window.workerCount--;
      }
    };
    window.stalled = window.nim.run('echo 42').catch(window.reason);
  });
  await page.waitForFunction(() => window.submitted);
  await page.clock.fastForward(30000);
  assert.equal(await page.evaluate(() => window.stalled), 'TIMEOUT');
  for (const mode of ['deserialize', 'bad', 'error']) {
    await page.evaluate((mode) => {
      window.workerResponse = mode;
    }, mode);
    assert.equal(await run(page), mode === 'error' ? 'WORKER' : 'PROTOCOL');
  }
  assert.deepEqual(
    await page.evaluate(() => {
      window.Worker = window.NativeWorker;
      return [window.workerCount, window.urls.size];
    }),
    [0, 0],
  );
  assert.equal((await run(page)).stdout, '42\n');
});

test('SDK: every pinned Nim reports its actual version with shared components', async (t) => {
  const { page, seen } = await setup(t);
  for (const v of info.nimVersions) {
    const result = await page.evaluate(async (version) => {
      const nim = window.NimPlay.createNim({ version });
      try {
        return await nim.run('echo NimVersion');
      } finally {
        nim.dispose();
      }
    }, v);
    assert.equal(result.stdout, v + '\n', JSON.stringify(result));
    assert.equal(result.version, v);
  }
  assert.equal(seen.length, 1 + info.artifacts.length);
});

test('SDK: only signed, complete and immutable release trees can be installed', () => {
  require('./sdk-release.cjs')(site, info.version, info.url.slice(0, -current.path.length));
});

test('SDK: old and new tags survive upgrade and rollback on a cold cache', async (t) => {
  const { page, policy, scripts, files, prefix, open } = await setup(t);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  const previous = resolve('build/previous-sdk');
  let old;
  if (existsSync(previous)) {
    old = release(previous);
    assert.notEqual(old.path, current.path);
    for (const { path } of old.info.artifacts) files.set(prefix + path, join(old.root, path));
  } else {
    // On the first release model an older immutable build with a different banner.
    const path = 'sdk/previous/nimplay.min.js';
    const js = Buffer.concat([Buffer.from('/* previous */\n'), current.js]);
    const integrity = 'sha384-' + createHash('sha384').update(js).digest('base64');
    const url = info.url.replace(current.path, path);
    old = {
      path,
      js,
      info: { url, integrity, nimVersions: info.nimVersions },
      snippet: current.snippet.replace(info.url, url).replace(info.integrity, integrity),
    };
  }
  scripts.set(prefix + old.path, old.js);
  for (const tag of [old, current, old]) {
    policy.tag = tag;
    await page.evaluate(async () => {
      for (const key of await caches.keys()) await caches.delete(key);
    });
    await open();
    const [v] = tag.info.nimVersions;
    assert.equal(
      await page.evaluate(
        async (version) => (await window.NimPlay.createNim({ version }).run('echo NimVersion')).stdout,
        v,
      ),
      v + '\n',
    );
  }
  scripts.set(prefix + old.path, current.js);
  await open();
  assert.equal(await page.evaluate(() => typeof window.NimPlay), 'undefined');
});
