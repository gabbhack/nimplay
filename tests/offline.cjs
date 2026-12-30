module.exports = ({ test, assert, open, run, setSource, packages }) => {
  test('Offline: save the app, download one compiler and run after a disconnected reload', async (t) => {
    const pkg = packages[0];
    const page = await open(t, '#v=' + pkg.id);
    await page.click('#manage');
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
    const other = await page.evaluate(async () => {
      const prefix = 'nimplay-shell:' + new URL('./', location);
      await caches.open(prefix + '|old');
      const other = prefix + 'other/|old';
      await caches.open(other);
      return other;
    });
    await page.click('#offline');
    await page.getByRole('button', { name: 'Disable offline' }).waitFor();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const shell = await page.evaluate(async () => {
      const prefix = 'nimplay-shell:' + new URL('./', location) + '|';
      const keys = (await caches.keys()).filter((name) => name.startsWith(prefix));
      const files = await (await caches.open(keys[0])).keys();
      return { keys, files: files.map((req) => new URL(req.url).pathname) };
    });
    assert.equal(shell.keys.length, 1);
    assert.deepEqual(shell.files.filter((p) => p.includes('/compilers/')).sort(), [
      '/compilers/fflate.js',
      '/compilers/index.json',
      '/compilers/wabt/wabt.js',
    ]);
    const restored = await page.evaluate(async (name) => {
      const cache = await caches.open(name);
      const url = 'compilers/wabt/wabt.js';
      await cache.delete(url);
      await fetch(url, { cache: 'no-store' });
      return (await cache.match(url))?.ok;
    }, shell.keys[0]);
    assert.equal(restored, true);
    const row = page.locator('#inventory .entry').first();
    await row.getByText('Download', { exact: true }).click();
    await row.getByText(/Downloaded/).waitFor();
    // Chromium 143 still lets service workers reach the server with setOffline(true).
    const disconnect = (route) => route.abort('internetdisconnected');
    await page.context().route('**/*', disconnect);
    await page.context().setOffline(true);
    assert.ok((await page.reload()).fromServiceWorker());
    await page.waitForSelector('#run:enabled');
    await setSource(page, 'when not declared(echo): import std/syncio\necho 42');
    await run(page);
    assert.equal(await page.textContent('.output'), '42\n');
    await page.click('#manage');
    await page.click('#offline');
    await page.getByRole('button', { name: 'Enable offline' }).waitFor();
    const keys = await page.evaluate(() => caches.keys());
    assert.ok(!keys.includes(shell.keys[0]));
    assert.ok(keys.includes(other));
    assert.ok(keys.includes('nimplay-compilers-v1'));
    await page.click('#offline');
    await page.locator('#offline-status').filter({ hasText: 'Could not save' }).waitFor();
    assert.equal(await page.textContent('#offline'), 'Enable offline');
    await page.context().unroute('**/*', disconnect);
    await page.context().setOffline(false);
    await page.click('#offline');
    await page.getByRole('button', { name: 'Disable offline' }).waitFor();
    await page.context().route('**/*', disconnect);
    await page.context().setOffline(true);
    assert.ok((await page.reload()).fromServiceWorker());
    await page.waitForSelector('#run:enabled');
  });

  test('Offline: a stale Enable button preserves a copy saved in another tab', async (t) => {
    const page = await open(t);
    const stale = await page.context().newPage();
    await stale.goto(page.url());
    await stale.waitForSelector('#run:enabled');
    await stale.click('#manage');
    await stale.waitForSelector('#offline:enabled');
    await page.click('#manage');
    await page.click('#offline');
    await page.getByRole('button', { name: 'Disable offline' }).waitFor();
    await page.context().route('**/*', (route) => route.abort('internetdisconnected'));
    await page.context().setOffline(true);
    await stale.click('#offline');
    await stale.waitForSelector('#offline:enabled');
    assert.equal(await stale.textContent('#offline'), 'Disable offline');
    assert.ok(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.active));
    assert.ok((await stale.reload()).fromServiceWorker());
  });

  test('Offline: blocked service worker access leaves the compiler catalog usable', async (t) => {
    const page = await open(t, '', {
      configure: (context) =>
        context.addInitScript(() => {
          Object.defineProperty(navigator, 'serviceWorker', {
            get() {
              throw new DOMException('Blocked', 'SecurityError');
            },
          });
        }),
    });
    await page.click('#manage');
    await page.locator('#offline-status').filter({ hasText: 'requires service workers' }).waitFor();
    assert.ok(await page.locator('#inventory .entry').count());
  });

  test('Offline: reopening the dialog retries an unavailable registration lookup', async (t) => {
    const page = await open(t);
    await page.evaluate(() => {
      const service = navigator.serviceWorker;
      const lookup = service.getRegistration;
      service.getRegistration = () => {
        service.getRegistration = lookup;
        throw Error('Temporary failure');
      };
    });
    await page.click('#manage');
    await page.locator('#offline-status').filter({ hasText: 'requires service workers' }).waitFor();
    await page.click('#dismiss');
    await page.click('#manage');
    await page.waitForSelector('#offline:enabled', { timeout: 2000 });
  });

  test('Offline: a mixed release fails installation and allows a retry', async (t) => {
    const page = await open(t);
    await page.click('#manage');
    await page
      .context()
      .route(
        /\/worker(?:-[\w-]+)?\.js$/,
        (route) => route.fulfill({ contentType: 'text/javascript', body: '// stale worker' }),
        { times: 1 },
      );
    await page.click('#offline');
    await page.locator('#offline-status').filter({ hasText: 'Could not save' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
    await page.click('#offline');
    await page.getByRole('button', { name: 'Disable offline' }).waitFor();
  });
};
