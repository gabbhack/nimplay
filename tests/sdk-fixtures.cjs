// Exercise the published bytes as an unrelated site, without the editor's service worker.
const { createHash } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const { once } = require('node:events');
const { readFileSync, readdirSync } = require('node:fs');
const { createServer } = require('node:http');
const { join, resolve, basename } = require('node:path');
const helpers = require('./fixtures.cjs');
const { assert } = helpers;
const site = resolve('build/sdk-site');
function release(root, embed = false) {
  const versions = readdirSync(join(root, 'sdk'));
  assert.equal(versions.length, 1);
  const dir = join(root, 'sdk', versions[0]);
  const info = JSON.parse(readFileSync(join(dir, 'release.json')));
  const name = embed ? 'nimplay-embed.min.js' : 'nimplay.min.js';
  if (embed) Object.assign(info, info.embed);
  const path = 'sdk/' + info.version + '/' + name;
  const js = readFileSync(join(dir, name));
  const snippet = readFileSync(join(dir, embed ? 'embed-snippet.txt' : 'snippet.txt'), 'utf8');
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

async function listen(t, address, handler) {
  const server = createServer(handler);
  server.listen(0, address);
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://' + (address === '127.0.0.1' ? address : 'localhost') + ':' + server.address().port;
}

async function setup(t, options = {}) {
  const seen = [],
    errors = [],
    workers = [];
  const prefix = options.prefix ?? '/nimplay/';
  const files = new Map(info.artifacts.map(({ path }) => [prefix + path, join(site, path)]));
  const tag = options.embed ? release(site, true) : current;
  const scripts = new Map([[prefix + tag.path, tag.js]]);
  const assets = prefix + 'sdk/' + info.version + '/';
  const policy = { tag, fault: '', file: 'nim.js', ...options };
  const held = Promise.withResolvers();
  const split = options.split ?? tag.snippet.includes('data-artifacts=');
  function serve(req, res) {
    const url = req.url;
    const origin = 'http://' + req.headers.host;
    seen.push({ url, origin, method: req.method, cookie: req.headers.cookie, referer: req.headers.referer });
    if (origin !== (files.has(url) ? artifacts : cdn)) return res.writeHead(404).end();
    const fault = basename(url) === policy.file ? policy.fault : '';
    res.setHeader(
      'Cache-Control',
      policy.httpCache && files.has(url) ? 'public, max-age=31536000, immutable' : 'no-store',
    );
    if (fault !== 'cors') res.setHeader('Access-Control-Allow-Origin', '*');
    if (fault === '404') return res.writeHead(404).end();
    if (fault === 'redirect') return res.writeHead(302, { Location: '/unexpected' }).end();
    if (url === assets + 'index.html' || url === assets + 'embed.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const demo = localize(readFileSync(join(dir, basename(url)), 'utf8'));
      const example = createHash('sha384')
        .update(readFileSync(join(dir, 'example.js')))
        .digest('base64');
      res.setHeader('Content-Security-Policy', csp(" 'sha384-" + example + "'"));
      return res.end(demo);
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
  }
  const cdn = await listen(t, '127.0.0.1', serve);
  const artifacts = split ? await listen(t, '127.0.0.1', serve) : cdn;
  // Only the trusted tag changes origins. Leave the displayed snippet intact.
  function localize(html) {
    const base = artifacts + prefix + 'artifacts/sha256/';
    return html.replace(/<script [^>]+>/, (script) => {
      const tag = script.replace(/ data-artifacts="[^"]*"/, '');
      return split || options.local ? tag.replace('<script ', '<script data-artifacts="' + base + '" ') : tag;
    });
  }
  function csp(extra = '') {
    return [
      "default-src 'none'",
      "frame-src 'none'",
      "style-src 'none'",
      "base-uri 'none'",
      "script-src '" +
        policy.tag.info.integrity +
        "'" +
        extra +
        (policy.noWasm ? '' : " 'wasm-unsafe-eval'") +
        (policy.sriOnly ? ' ' + cdn : ''),
      'worker-src ' + (policy.noBlob ? "'none'" : 'blob:'),
      'connect-src ' + (policy.examples ? "'self' " : '') + artifacts,
    ].join('; ');
  }
  // A real socket gives the author a loopback address, including on IPv6 hosts.
  const { address } = await lookup('localhost');
  assert.ok(['::1', '127.0.0.1'].includes(address));
  const author = await listen(t, address, (req, res) => {
    const { tag } = policy;
    if (policy.examples) {
      if (!req.url.startsWith('/article?')) return policy.examples(req, res);
      res.setHeader('Set-Cookie', 'article=private; Path=/');
    }
    if (req.url === '/local.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(tag.js);
    const src = cdn + prefix + tag.path;
    let html = localize(
      tag.snippet.replace(/src="[^"]+"/, 'src="' + (policy.local ? '/local.js' : src) + '"'),
    );
    if (policy.attrs) {
      if (policy.attrs.includes('data-version=')) html = html.replace(/ data-version="[^"]*"/, '');
      html = html.replace('<script ', '<script ' + policy.attrs + ' ');
    }
    if (policy.repeat) html += html.replace('<script ', '<script data-auto="false" ');
    html += policy.body || '';
    if (policy.namedImage)
      html = '<img name="currentScript" src="/avatar" data-artifacts="' + cdn + '/unrelated/">' + html;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': csp(),
      'Cache-Control': 'no-store',
    });
    res.end('<!doctype html><title>Article</title>' + html);
  });
  const context = await helpers.browser.newContext({
    serviceWorkers: 'block',
    javaScriptEnabled: !options.noScript,
  });
  const article = author.replace('127.0.0.1', 'localhost') + '/article';
  // Playwright routing disables the browser HTTP cache. The cache test uses the loopback-only CSP.
  if (!options.httpCache)
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if ([new URL(article).origin, cdn, artifacts].includes(url.origin)) return route.continue();
      errors.push('Unexpected request: ' + url);
      return route.abort();
    });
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
  if (options.init) await page.addInitScript(options.init);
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
    artifacts,
    mirror: cdn + assets + (options.embed ? 'embed.html' : 'index.html'),
  };
}

function embed(t, body, options = {}) {
  return setup(t, { embed: true, split: true, body, ...options });
}

module.exports = { setup, embed, site, current, release };
