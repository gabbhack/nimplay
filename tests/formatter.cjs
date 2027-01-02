const { existsSync } = require('node:fs');
const { get } = require('node:http');
const { join } = require('node:path');

async function format(page, message) {
  await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.focus());
  await page.keyboard.press('Shift+Alt+f');
  if (message) await page.locator('#notice').filter({ hasText: message }).waitFor();
}

module.exports = ({ root, test, assert, open, source, setSource, addFile, fileTab, listen }) => {
  const built = existsSync(join(root, 'compilers/nimpretty/manifest.json'));
  test('nimpretty: a missing build leaves the module editable', async (t) => {
    const page = await open(t);
    await page.route('**/compilers/nimpretty/**', (route) => route.fulfill({ status: 404 }));
    await setSource(page, 'let n=1');
    await format(page, 'Formatter unavailable');
    assert.equal(await source(page), 'let n=1');
  });

  test(
    'nimpretty: format only the active module, undo in one step and reuse offline',
    { skip: !built },
    async (t) => {
      const original = 'proc hi*(name:string):string=\n    result="😀" &  name # hi';
      const page = await open(t);
      await setSource(page, 'let n=1');
      await addFile(page, 'lib/hi', original);
      await format(page, 'Formatted with nimpretty');
      assert.equal(await source(page), 'proc hi*(name: string): string =\n  result = "😀" & name # hi\n');
      await format(page, 'Already formatted');
      await page.keyboard.press('Control+z');
      assert.equal(await source(page), original);
      await fileTab(page, 'main.nim').click();
      assert.equal(await source(page), 'let n=1');
      await page.context().setOffline(true);
      await format(page, 'Formatted with nimpretty');
      assert.equal(await source(page), 'let n = 1\n');
    },
  );

  test('nimpretty: invalid and truncated input never overwrite the editor', { skip: !built }, async (t) => {
    const page = await open(t);
    for (const [input, message] of [
      ['let =', 'Error:'],
      ['echo 1\0echo 2', 'NUL'],
    ]) {
      await setSource(page, input);
      await format(page, message);
      assert.equal(await source(page), input);
    }
  });

  for (const action of ['editing', 'switching modules']) {
    test(`nimpretty: discard a late result after ${action}`, { skip: !built }, async (t) => {
      const page = await open(t);
      await setSource(page, 'let x=1');
      if (action === 'switching modules') await addFile(page, 'lib/hi', 'let x=1');
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      await page.route('**/nimpretty.wasm', async (route) => {
        await gate;
        await route.continue();
      });
      const started = page.waitForRequest('**/nimpretty.wasm');
      try {
        await format(page);
        await started;
        if (action === 'editing') await setSource(page, 'let x=2');
        else await fileTab(page, 'main.nim').click();
      } finally {
        release();
      }
      await page.locator('#notice').filter({ hasText: 'Formatting skipped' }).waitFor();
      assert.equal(await source(page), action === 'editing' ? 'let x=2' : 'let x=1');
      if (action === 'switching modules') {
        await fileTab(page, 'lib/hi.nim').click();
        assert.equal(await source(page), 'let x=1');
      }
    });
  }

  test('nimpretty: recover from an immutable bad script after reload', { skip: !built }, async (t) => {
    const page = await open(t);
    const origin = page.url();
    let scripts = 0;
    // Playwright routing disables the HTTP cache. Serve one cacheable failure over HTTP.
    const server = await listen(t, '127.0.0.1', (req, res) => {
      if (req.url.endsWith('/nimpretty.js') && ++scripts === 1) {
        return res.writeHead(200, { 'Cache-Control': 'max-age=31536000, immutable' }).end('bad');
      }
      get(origin + req.url.slice(1), (response) => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      });
    });
    await page.goto(server);
    await page.waitForSelector('#run:enabled');
    await setSource(page, 'let n=1');
    await format(page, 'Checksum mismatch');
    await page.reload();
    await page.waitForSelector('#run:enabled');
    await setSource(page, 'let n=2');
    await format(page, 'Formatted with nimpretty');
    assert.equal(await source(page), 'let n = 2\n');
    assert.equal(scripts, 2);
  });

  test(
    'nimpretty: verify both stored and downloaded scripts before execution',
    { skip: !built },
    async (t) => {
      const page = await open(t);
      await setSource(page, 'let n=1');
      await format(page, 'Formatted with nimpretty');
      const corrupt = await page.evaluate(async () => {
        const cache = await caches.open('nimplay-nimpretty-v1');
        const key = (await cache.keys()).find((req) => req.url.includes('nimpretty.js?'));
        const js = await (await cache.match(key)).text();
        const changed = js.slice(0, -1) + (js.endsWith('\n') ? ' ' : '\n');
        await cache.put(key, new Response(changed));
        return changed;
      });
      await page.route('**/nimpretty.js', (route) => route.fulfill({ body: corrupt }), { times: 1 });
      await setSource(page, 'let n=2');
      await format(page, 'Checksum mismatch');
      assert.equal(await source(page), 'let n=2');
      await format(page, 'Formatted with nimpretty');
      assert.equal(await source(page), 'let n = 2\n');
    },
  );
};
