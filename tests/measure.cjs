const { test, assert, open, packages } = require('./fixtures.cjs');

test('cold editor and Linux SDL2 first frame', async (t) => {
  const page = await open(t);
  const initial = await page.evaluate(() => {
    const resources = [
      ...performance.getEntriesByType('navigation'),
      ...performance.getEntriesByType('resource'),
    ];
    const bytes = (entries) => entries.reduce((sum, entry) => sum + entry.encodedBodySize, 0);
    return {
      readyMs: Math.round(performance.now()),
      bytes: bytes(resources),
      jsBytes: bytes(resources.filter((r) => new URL(r.name).pathname.endsWith('.js'))),
      compilerRequests: resources
        .map((r) => new URL(r.name).pathname)
        .filter((path) => path.includes('/compilers/') || path.includes('/artifacts/')),
    };
  });
  assert.deepEqual(initial.compilerRequests, ['/compilers/index.json']);
  await page.selectOption('#examples', 'linux-sdl');
  assert.equal(await page.inputValue('.compiler'), '2.4.4');
  const start = performance.now();
  await page.click('#run');
  await page.waitForFunction(
    () => {
      const ctx = document.querySelector('.output canvas')?.getContext('2d');
      const [r, g, b] = ctx?.getImageData(100, 100, 1, 1).data || [];
      return ((r << 16) | (g << 8) | b) === 0x3096d2;
    },
    null,
    { timeout: 35000 },
  );
  console.log({
    chromium: page.context().browser().version(),
    compilers: packages.length,
    ...initial,
    guiMs: Math.round(performance.now() - start),
  });
});
