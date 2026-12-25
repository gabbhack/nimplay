module.exports = ({ test, assert, open, run, source, setSource, packages }) => {
  async function command(page, label) {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(label);
    await page.keyboard.press('Enter');
  }

  test('Commands: keyboard selection, Escape, theme persistence and compact layout', async (t) => {
    const page = await open(t);
    const original = await source(page);
    await page.click('#editor');
    await page.keyboard.press('Control+k');
    await page.keyboard.press('ArrowUp');
    assert.match(await page.textContent('#command-list [aria-selected=true]'), /Run|run/);
    await page.keyboard.press('ArrowDown');
    assert.match(await page.textContent('#command-list [aria-selected=true]'), /definition/);
    await page.keyboard.type('missing command');
    assert.ok(await page.isVisible('#no-command'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#command-palette', { state: 'hidden' });
    assert.equal(await source(page), original);
    await command(page, 'light theme');
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');
    for (const [width, height] of [
      [320, 568],
      [320, 460],
      [390, 844],
      [768, 840],
      [1032, 680],
    ]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.isVisible('#commands svg'));
      if (width <= 520 && height <= 480) {
        assert.ok(await page.isVisible('#manage svg'));
        assert.ok(await page.isVisible('#share svg'));
      }
      await page.click('#commands');
      assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
      await page.keyboard.press('Escape');
    }
    await command(page, 'dark theme');
    assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
    await command(page, 'compiler flags');
    assert.ok(await page.isVisible('#flag-settings'));
  });

  test('Commands: the embed link opens the edited project when the catalog fails', async (t) => {
    const page = await open(t);
    const id = packages[0].id;
    await setSource(page, 'echo 10');
    await page.click('#projects');
    await page.route('**/compilers/index.json', (route) => route.fulfill({ status: 404 }));
    await page.goto(page.url() + '?embed=1&theme=light#b=ZWNobyAyMg&v=' + id + '&flags=-d:demo');
    await page.getByText('Compiler catalog unavailable.', { exact: false }).first().waitFor();
    await setSource(page, 'echo "embed"');
    const opened = page.context().waitForEvent('page');
    await page.click('.brand', { button: 'middle' });
    const full = await opened;
    await full.waitForSelector('#run:enabled');
    assert.equal(new URL(full.url()).search, '');
    assert.equal(await source(full), 'echo "embed"');
    assert.equal(await full.evaluate(() => window.opener), null);
    assert.equal(await full.inputValue('.compiler'), id);
    assert.equal(await full.getAttribute('#flags', 'title'), '-d:demo');
  });

  test('Commands: embed preserves a runnable project without reading or overwriting local drafts', async (t) => {
    const page = await open(t);
    const code = 'when not declared(echo): import std/syncio\necho "<Nim & WASM>"';
    const id = packages[0].id;
    await setSource(page, 'echo "Local draft"');
    await page.click('#projects');
    await page.click('#close-projects');
    const lesson = await page.context().newPage();
    await lesson.goto(page.url() + '?theme=light#v=' + id);
    await lesson.waitForSelector('#run:enabled');
    await setSource(lesson, code);
    await lesson.evaluate(() => {
      navigator.clipboard.writeText = async (value) => {
        window.snippet = value;
      };
    });
    await command(lesson, 'embed');
    await lesson.waitForFunction(() => window.snippet);
    const snippet = await lesson.evaluate(() => window.snippet);
    assert.ok(snippet.includes('embed=1&amp;theme=light#c=1.') && !snippet.includes('Local draft'));
    await lesson.close();
    const before = await page.evaluate(() => JSON.stringify(localStorage));
    const host = await page.context().newPage();
    host.setDefaultTimeout(15000);
    await host.goto(page.url().replace('127.0.0.1', 'localhost') + 'examples/');
    const requests = [];
    host.on('request', (req) => requests.push(req.url()));
    await host.setContent(snippet);
    const frame = host.frames()[1];
    await frame.waitForSelector('#run:enabled');
    assert.equal(await frame.getAttribute('html', 'data-theme'), 'light');
    assert.ok(await frame.isHidden('#projects'));
    assert.equal(await source(frame), code);
    assert.ok(
      !requests.some((url) => url.includes('.wasm') || url.includes('https:') || url.includes('<Nim')),
    );
    await run(frame);
    assert.equal(await frame.textContent('.output'), '<Nim & WASM>\n');
    await setSource(frame, 'echo 2');
    const opened = host.context().waitForEvent('page');
    await frame.click('.brand');
    const full = await opened;
    await full.waitForSelector('#run:enabled');
    assert.equal(new URL(full.url()).search, '');
    assert.equal(await source(full), 'echo 2');
    await full.close();
    await host.close();
    assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
  });
};
