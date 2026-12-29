const { resolve } = require('node:path');
process.env.NIMPLAY_TEST_MOUNT = resolve('build/blog-local');
const fixtures = require('./fixtures.cjs');
const { test, assert } = fixtures;

test('Hugo: prepared exercise and ordinary Markdown run below the project prefix', async (t) => {
  const page = await fixtures.browser.newPage({ serviceWorkers: 'block' });
  t.after(() => page.context().close());
  const seen = [];
  await page.route('**/*', (route) => {
    const url = route.request().url();
    seen.push(url);
    return url.startsWith(fixtures.url) ? route.continue() : route.abort();
  });
  await page.goto(fixtures.url + 'guide/');
  const controls = page.locator('nim-play-controls');
  assert.equal(await controls.count(), 2);
  assert.equal(seen.length, 2);
  const exercise = controls.last();
  const status = exercise.getByRole('status');
  await exercise.getByRole('button', { name: 'Run', exact: true }).click();
  await status.filter({ hasText: 'Exit code 0' }).waitFor();
  assert.equal(await exercise.locator('[part=stdout]').textContent(), 'Ada\n');
  await exercise.getByRole('button', { name: 'Check' }).click();
  await exercise.locator('[part=comparison]').filter({ hasText: 'First difference' }).waitFor();
  assert.deepEqual(
    seen.slice(2).map((url) => new URL(url).pathname.replace(/[a-f0-9]{64}/, 'hash')),
    ['/guide/programs/hash.json', '/guide/programs/hash.wasm'],
  );
  const fence = controls.first();
  await fence.getByRole('button', { name: 'Run', exact: true }).click();
  await fence.getByRole('status').filter({ hasText: 'Exit code 0' }).waitFor();
  assert.equal(await fence.locator('[part=stdout]').textContent(), '42\n');
  assert.equal(seen.filter((url) => url.includes('/mirror/artifacts/sha256/')).length, 8);
});
