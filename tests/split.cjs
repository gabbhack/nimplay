const { before, after } = require('node:test');
const { mkdtempSync, rmSync, symlinkSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { startObjects } = require('./split-server.cjs');

// Serve only the final Pages tree on this origin, below a project prefix.
process.env.NIMPLAY_SITE = resolve('build/pages-site');
const mount = mkdtempSync(join(tmpdir(), 'nimplay-split-'));
after(() => rmSync(mount, { recursive: true, force: true }));
symlinkSync(process.env.NIMPLAY_SITE, join(mount, 'article'), 'dir');
process.env.NIMPLAY_TEST_MOUNT = mount;
const { test, assert, open, run, source, setSource, nimony, packages, root } = require('./fixtures.cjs');
const version = '2.4.4';
const hello = 'when not declared(echo): import std/syncio\necho 42';
const toolchain = packages.find((p) => p.id === version);
let objects;
before(async () => {
  objects = await startObjects();
});
after(() => objects?.close());

async function editor(t, fragment = '#v=' + version) {
  objects.seen.length = 0;
  objects.clear();
  const page = await open(t, 'article/' + fragment, { memory: 8 });
  assert.equal(objects.seen.length, 0);
  await page.context().addCookies([{ url: objects.base, name: 'private', value: 'private' }]);
  await setSource(page, hello);
  return page;
}

const requests = (name) => objects.seen.filter((entry) => entry.name === name);
async function startFormat(page, n) {
  await setSource(page, 'let n=' + n);
  await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.focus());
  await page.keyboard.press('Shift+Alt+f');
}

async function format(page, n) {
  await startFormat(page, n);
  await page.locator('#notice').filter({ hasText: 'Formatted with nimpretty' }).waitFor();
  assert.equal(await source(page), 'let n = ' + n + '\n');
}

async function keys(page, name) {
  return page.evaluate(
    async (name) => (await (await caches.open(name)).keys()).map((req) => req.url).sort(),
    name,
  );
}

test('Split: compiler and formatter download by digest and keep the original local cache keys', async (t) => {
  const page = await editor(t);
  await run(page);
  assert.equal(await page.textContent('.output'), '42\n');
  await format(page, 1);
  const local = new URL('compilers/', page.url());
  const paths = [];
  function expected(id, files) {
    return Object.entries(files)
      .filter(([name]) => name !== 'stdlib.json')
      .map(([name, { sha256, folder }]) => {
        paths.push('artifacts/sha256/' + sha256 + '/' + name);
        return new URL((folder || id) + '/' + name + '?v=' + sha256, local).href;
      });
  }
  assert.deepEqual(await keys(page, 'nimplay-compilers-v1'), expected(version, toolchain.files).sort());
  const manifest = JSON.parse(readFileSync(join(root, 'compilers/nimpretty/manifest.json')));
  const pretty = expected('nimpretty', manifest.files);
  pretty.push(new URL('nimpretty/manifest.json', local).href);
  assert.deepEqual(await keys(page, 'nimplay-nimpretty-v1'), pretty.sort());
  assert.deepEqual(objects.seen.map((r) => r.path).sort(), paths.sort());
  for (const { method, headers } of objects.seen) {
    assert.equal(method, 'GET');
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.referer, undefined);
    assert.equal(headers.origin, local.origin);
    assert.equal(headers['cache-control'], undefined);
  }
  await page.reload();
  await page.waitForSelector('#run:enabled');
  await setSource(page, hello);
  await run(page);
  await format(page, 2);
  assert.equal(objects.seen.length, paths.length);
});

test('Split: repeated WAT across Nim and Nimony shares one transfer without offline setup', async (t) => {
  const page = await editor(t, '#v=' + version + ',' + nimony.id + '&f=wat,wat');
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
  const held = objects.fail('wabt.js', 'hold');
  await page.click('#run');
  const panes = page.locator('article');
  const size = (objects.artifacts.find((f) => f.path.endsWith('/wabt.js')).size / 1e6).toFixed(1);
  await page
    .locator('.state')
    .filter({ hasText: '/ ' + size + ' MB' })
    .nth(1)
    .waitFor();
  const release = await held;
  await panes.first().locator('.single').click();
  release();
  await panes.last().locator('.state').filter({ hasText: 'Exit 0' }).waitFor();
  assert.equal(await panes.first().locator('.result code').count(), 0);
  await run(page);
  await run(page);
  assert.equal(await page.locator('.result code').filter({ hasText: '(module' }).count(), 2);
  assert.equal(requests('wabt.js').length, 1);
});

test('Split: both engines generate WAT and the formatter works after a disconnected reload', async (t) => {
  const page = await editor(t, '#v=' + version + ',' + nimony.id);
  await format(page, 1);
  await setSource(page, hello);
  await run(page);
  assert.deepEqual(await page.locator('.output').allTextContents(), ['42\n', '42\n']);
  assert.equal(requests('wabt.js').length, 0);
  await page.click('#manage');
  await page.click('#offline');
  await page.getByRole('button', { name: 'Disable offline' }).waitFor();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const shell = await page.evaluate(async () =>
    (await caches.keys()).find((k) => k.startsWith('nimplay-shell:')),
  );
  const cached = await keys(page, shell);
  assert.deepEqual(
    cached.filter((k) => k.startsWith(objects.base)),
    [objects.base + requests('wabt.js')[0].path.split('/').slice(-2).join('/')],
  );
  assert.equal(requests('wabt.js').length, 1);
  // A catch-all Playwright route disables HTTP caching and changes the
  // request cache mode seen by the worker. Take down the origin instead.
  await (await page.context().newCDPSession(page)).send('Network.clearBrowserCache');
  objects.fail('wabt.js', '404');
  await page.context().setOffline(true);
  assert.ok((await page.reload()).fromServiceWorker());
  await page.waitForSelector('#run:enabled');
  await format(page, 2);
  await setSource(page, hello);
  for (const select of await page.locator('.format').all()) await select.selectOption('wat');
  await run(page);
  assert.equal(await page.locator('.result code').filter({ hasText: '(module' }).count(), 2);
  assert.equal(requests('wabt.js').length, 1);
});

function assertReloaded(name) {
  const retried = requests(name);
  assert.equal(retried.length, 2);
  assert.equal(retried[0].path, retried[1].path);
  assert.equal(retried[1].headers['cache-control'], 'no-cache');
  assert.equal(objects.seen.filter((r) => r.headers['cache-control']).length, 1);
}

for (const [fault, hasText, description] of [
  ['corrupt', 'Checksum mismatch: nim.js', 'corrupt'],
  ['cached-404', 'nim.js: HTTP 404', 'cached 404'],
]) {
  test('Split: only an explicit Run bypasses a ' + description + ' response', async (t) => {
    const page = await editor(t);
    objects.fail('nim.js', fault);
    await page.click('#run');
    await page.locator('.output').filter({ hasText }).waitFor();
    assert.equal(requests('nim.js').length, 1);
    objects.clear();
    await run(page);
    assert.equal(await page.textContent('.output'), '42\n');
    assertReloaded('nim.js');
  });
}

for (const [fault, description] of [
  ['cached-404', 'cached 404'],
  ['redirect', 'cached redirect'],
  ['cors', 'CORS failure'],
  ['gzip', 'damaged gzip response'],
]) {
  test('Split: only an explicit Format bypasses a ' + description, async (t) => {
    const page = await editor(t);
    objects.fail('nimpretty.js', fault);
    await startFormat(page, 1);
    await page.locator('#notice').filter({ hasText: 'Formatter unavailable' }).waitFor();
    assert.equal(await source(page), 'let n=1');
    assert.equal(requests('nimpretty.js').length, 1);
    assert.equal(requests('unexpected').length, 0);
    objects.clear();
    await format(page, 1);
    assertReloaded('nimpretty.js');
  });
}

test('Split: Stop and replacing a pending Format leave HTTP caching enabled', async (t) => {
  const page = await editor(t);
  const held = objects.fail('nim.js', 'hold');
  await page.click('#run');
  const release = await held;
  await page.click('.single');
  await page.waitForSelector('.compiler:enabled');
  release();
  objects.clear();
  await run(page);
  assert.equal(requests('nim.js').length, 2);
  const pending = objects.fail('nimpretty.js', 'hold');
  await startFormat(page, 1);
  const finish = await pending;
  objects.clear();
  await format(page, 2);
  finish();
  assert.equal(requests('nimpretty.js').length, 2);
  assert.ok(objects.seen.every((r) => !r.headers['cache-control']));
});

test('Split: only the active offline shell covers the WAT download', async (t) => {
  const page = await editor(t);
  await run(page);
  await page.selectOption('.format', 'wat');
  const generate = page.locator('#run').filter({ hasText: /^Generate$/ });
  const partial = page.locator('.state').filter({ hasText: /Partial .* remaining/ });
  await partial.waitFor();
  await page.click('#manage');
  await page.click('#offline');
  await page.getByRole('button', { name: 'Disable offline' }).waitFor();
  await page.click('#dismiss');
  await generate.waitFor();
  assert.equal(requests('wabt.js').length, 1);
  await page.reload();
  await page.waitForSelector('#run:enabled');
  await page.selectOption('.format', 'wat');
  await generate.waitFor();
  assert.doesNotMatch(await page.textContent('.state'), /remaining/);
  // A waiting release may have the same object even if the active shell lost it.
  const key = await page.evaluate(async () => {
    const name = (await caches.keys()).find((k) => k.startsWith('nimplay-shell:'));
    const shell = await caches.open(name);
    const request = (await shell.keys()).find((r) => r.url.endsWith('/wabt.js'));
    await (await caches.open(name + '-waiting')).put(request, await shell.match(request));
    await shell.delete(request);
    return { name, url: request.url };
  });
  await page.click('#manage');
  await page.click('#dismiss');
  await partial.waitFor();
  // A cache miss must repair the active shell with an SRI-checked response.
  await (await page.context().newCDPSession(page)).send('Network.clearBrowserCache');
  const load = () => page.evaluate((url) => fetch(url, { credentials: 'omit' }), key.url);
  objects.fail('wabt.js', 'corrupt');
  await assert.rejects(load(), /Failed to fetch/);
  assert.ok(!(await keys(page, key.name)).includes(key.url));
  objects.clear();
  await load();
  assert.ok((await keys(page, key.name)).includes(key.url));
  await generate.waitFor();
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForSelector('#run:enabled');
  await other.click('#manage');
  await other.click('#offline');
  await other.getByRole('button', { name: 'Enable offline' }).waitFor();
  await partial.waitFor();
  assert.equal(requests('wabt.js').length, 3);
});

for (const tab of ['the same', 'another']) {
  test('Split: offline installation in ' + tab + ' tab repairs corrupt immutable WABT', async (t) => {
    const page = await editor(t, '#v=' + version + '&f=wat');
    objects.fail('wabt.js', 'corrupt');
    await page.click('#run');
    await page.locator('.output').filter({ hasText: 'Checksum mismatch: wabt.js' }).waitFor();
    objects.clear();
    const installer = tab === 'the same' ? page : await page.context().newPage();
    if (installer !== page) await installer.goto(page.url());
    await installer.click('#manage');
    await installer.click('#offline');
    await installer.locator('#offline:enabled').waitFor();
    assert.equal(await installer.textContent('#offline'), 'Disable offline');
    assert.equal(requests('wabt.js').length, 2);
    assert.equal(requests('wabt.js')[1].headers['cache-control'], 'no-cache');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await installer.click('#dismiss');
    // The current tab must use the restored shell even before a page reload.
    await (await page.context().newCDPSession(page)).send('Network.clearBrowserCache');
    objects.fail('wabt.js', '404');
    await page.context().setOffline(true);
    await run(page);
    assert.match(await page.textContent('.result code'), /^\(module/);
    assert.equal(requests('wabt.js').length, 2);
  });
}

test('Split: repairing WABT restores the current shell across a disconnected reload', async (t) => {
  const page = await editor(t, '#v=' + version + '&f=wat');
  await page.click('#manage');
  await page.click('#offline');
  await page.getByRole('button', { name: 'Disable offline' }).waitFor();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.click('#dismiss');
  const wabt = await page.evaluate(async () => {
    const shell = await caches.open((await caches.keys()).find((k) => k.startsWith('nimplay-shell:')));
    const request = (await shell.keys()).find((r) => r.url.endsWith('/wabt.js'));
    const bytes = new Uint8Array(await (await shell.match(request)).arrayBuffer());
    bytes[0] ^= 1;
    await shell.put(request, new Response(bytes));
    return request.url;
  });
  await page.click('#run');
  await page.locator('.output').filter({ hasText: 'Checksum mismatch: wabt.js' }).waitFor();
  assert.equal(requests('wabt.js').length, 1);
  await run(page);
  assert.match(await page.textContent('.result code'), /^\(module/);
  assert.equal(requests('wabt.js').length, 2);
  // A later bad response must not replace the repaired copy.
  objects.fail('wabt.js', 'corrupt');
  await assert.rejects(
    page.evaluate((url) => fetch(url, { cache: 'reload', credentials: 'omit' }), wabt),
    /Failed to fetch/,
  );
  assert.equal(requests('wabt.js').length, 3);
  await (await page.context().newCDPSession(page)).send('Network.clearBrowserCache');
  objects.fail('wabt.js', '404');
  await page.context().setOffline(true);
  assert.ok((await page.reload()).fromServiceWorker());
  await page.waitForSelector('#run:enabled');
  await setSource(page, hello);
  await run(page);
  assert.match(await page.textContent('.result code'), /^\(module/);
  assert.equal(requests('wabt.js').length, 3);
});

test('Split: corrupt WABT prevents offline installation and WAT without blocking ordinary Run', async (t) => {
  const page = await editor(t);
  objects.fail('wabt.js', 'corrupt');
  await page.click('#manage');
  await page.click('#offline');
  await page.locator('#offline-status').filter({ hasText: 'Could not save' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
  await page.click('#dismiss');
  await run(page);
  await page.selectOption('.format', 'wat');
  await page.click('#run');
  await page.locator('.output').filter({ hasText: 'Checksum mismatch: wabt.js' }).waitFor();
  objects.clear();
  await run(page);
  assert.match(await page.textContent('.result code'), /^\(module/);
});

for (const fault of ['cors', 'redirect', 'gzip', '404', 'long']) {
  test('Split: compiler refuses ' + fault + ' without a worker or alternate path', async (t) => {
    const page = await editor(t);
    const workers = [];
    page.on('worker', (worker) => workers.push(worker.url()));
    objects.fail('nim.js', fault);
    await page.click('#run');
    await page.locator('.state.failed').waitFor();
    assert.equal(requests('nim.js').length, 1);
    assert.equal(requests('unexpected').length, 0);
    assert.deepEqual(workers, []);
    if (fault === 'redirect' || fault === 'cors' || fault === 'gzip') {
      objects.clear();
      await run(page);
      assertReloaded('nim.js');
    }
  });
}
