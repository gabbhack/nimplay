// Compare complete releases on one server, with a fresh Chromium context per navigation.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { extname, join } = require('node:path');
const { gzipSync } = require('node:zlib');
const { chromium } = require('playwright');

const sites = process.argv.slice(2);
if (!sites.length) sites.push('dist');
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};
const files = new Map();
for (const [i, site] of sites.entries()) {
  const script = readFileSync(join(site, 'sw.js'), 'utf8');
  const shell = JSON.parse(script.split('const files = ')[1].split(';')[0]);
  for (const name of Object.keys(shell)) {
    if (name.startsWith('compilers/') && name !== 'compilers/index.json') continue;
    const raw = readFileSync(join(site, name));
    const type = types[extname(name)];
    const gzip = type === 'image/png' ? raw : gzipSync(raw, { level: 9 });
    files.set('/' + i + '/' + (name === 'index.html' ? '' : name), { type, raw, gzip });
  }
}
let limited = false;
const server = createServer((req, res) => {
  const file = files.get(req.url.split('?')[0]);
  if (!file) return res.writeHead(404).end();
  const body = limited ? file.gzip : file.raw;
  if (body !== file.raw) res.setHeader('Content-Encoding', 'gzip');
  res
    .writeHead(200, { 'Content-Type': file.type, 'Content-Length': body.length, 'Cache-Control': 'no-store' })
    .end(body);
});

async function measure(browser, i) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    const session = await page.context().newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled', { cacheDisabled: true });
    if (limited)
      await session.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 80,
        downloadThroughput: 625000,
        uploadThroughput: 250000,
      });
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.CodeMirror')?.CodeMirror) return;
        window.editorMs ??= performance.now();
        if (document.querySelector('#run:enabled')) {
          window.runMs = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(document, { subtree: true, attributes: true, childList: true });
    });
    await page.goto('http://127.0.0.1:' + server.address().port + '/' + i + '/');
    await page.waitForFunction(() => window.runMs);
    const result = await page.evaluate(() => {
      const entries = [
        ...performance.getEntriesByType('navigation'),
        ...performance.getEntriesByType('resource'),
      ];
      const js = entries.filter((entry) => new URL(entry.name).pathname.endsWith('.js'));
      const sum = (list, key) => list.reduce((n, entry) => n + entry[key], 0);
      return {
        compiler: entries
          .map((entry) => new URL(entry.name).pathname)
          .filter((path) => path.includes('/compilers/') || path.includes('/artifacts/sha256/')),
        editorMs: window.editorMs,
        runMs: window.runMs,
        requests: entries.length,
        jsRequests: js.length,
        bytes: sum(entries, 'encodedBodySize'),
        js: sum(js, 'encodedBodySize'),
        raw: sum(entries, 'decodedBodySize'),
        rawJS: sum(js, 'decodedBodySize'),
      };
    });
    assert.deepEqual(result.compiler, ['/' + i + '/compilers/index.json']);
    return result;
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    console.error(process.version, browser.version(), sites);
    for (const profile of ['local', 'limited']) {
      limited = profile === 'limited';
      // After warm-up, rotate and reverse to cover all six orders twice for three limited builds.
      for (let round = -1; round < (limited ? 12 : 10); round++) {
        const order = [...sites.keys()];
        order.push(...order.splice(0, Math.max(0, round) % sites.length));
        if (Math.floor(round / sites.length) % 2) order.reverse();
        for (const i of order) {
          const result = await measure(browser, i);
          if (round >= 0) console.log(JSON.stringify({ profile, round, site: sites[i], ...result }));
        }
      }
    }
  } finally {
    server.close();
    await browser.close();
  }
}

void main();
