// Exercise the actual generated packages, not mocked compiler responses.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readLink } = require('../web/src/infrastructure/share.ts');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');
const root = resolve(__dirname, '..', process.env.NIMPLAY_SITE || 'dist');
const { existsSync, readdirSync } = require('node:fs');
const assets = resolve(root, 'assets');
const workspace = existsSync(assets) && readdirSync(assets).find((name) => /^workspace-.+\.js$/.test(name));
const packages = require(resolve(root, 'compilers/index.json'));
const nim = packages.find((p) => p.engine === 'Nim');
const nimony = packages.find((p) => p.engine === 'Nimony');
const wasiPaths = new Set(
  Object.entries(nim?.files ?? {})
    .filter(([, file]) => file.folder === 'wasi')
    .map(([name, file]) => '/artifacts/sha256/' + file.sha256 + '/' + name),
);
let server, browser, url;

before(async () => {
  server = spawn('python3', ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1', '--directory', root], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const [message] = await Promise.race([
    once(server.stdout, 'data'),
    once(server, 'exit').then(([code]) => {
      throw Error('Test server exited with code ' + code);
    }),
  ]);
  url = 'http://127.0.0.1:' + message.toString().match(/port (\d+)/)[1] + '/';
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
});
after(async () => {
  server?.kill();
  await browser?.close();
});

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

async function open(t, fragment = '', { memory, touch = false } = {}) {
  const context = await browser.newContext({ hasTouch: touch });
  if (workspace)
    await context.addInitScript((path) => {
      window.workspace = path;
    }, './assets/' + workspace);
  const page = await context.newPage();
  if (memory || touch)
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, 'deviceMemory', { value });
    }, memory);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(async () => {
    await page.context().close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(15000);
  await page.goto(url + fragment);
  await page.waitForSelector('#run:enabled');
  return page;
}

async function waitForExit(page, code) {
  // Six panes can mean six serial compilations. Keep the normal timeout
  // for each new result, regardless of which worker finishes next.
  const states = page.locator('.state');
  const count = await states.count();
  assert.ok(count);
  const done = states.filter({ hasText: new RegExp(`^Exit ${code}$`) });
  for (let i = 0; i < count; i++) await done.nth(i).waitFor({ state: 'attached' });
}

async function run(page, code = 0) {
  await page.click('#run');
  await waitForExit(page, code);
}

function setSource(page, text) {
  return page.evaluate((text) => document.querySelector('.CodeMirror').CodeMirror.setValue(text), text);
}

function source(page) {
  return page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getValue());
}

const fileTab = (page, name) => page.locator('#file-tabs').getByText(name, { exact: true });
async function addFile(page, name, content) {
  await page.click('#add-file');
  await page.fill('#file-name', name);
  await page.click('#save-file');
  await page.waitForSelector('#file-dialog', { state: 'hidden' });
  await setSource(page, content);
}

function sharedProject(url) {
  return readLink(new URL(url).hash, '');
}

module.exports = {
  sharedProject,
  wasiPaths,
  test,
  assert,
  root,
  listen,
  packages,
  nim,
  nimony,
  open,
  run,
  waitForExit,
  source,
  setSource,
  addFile,
  fileTab,
  get browser() {
    return browser;
  },
  get url() {
    return url;
  },
};
