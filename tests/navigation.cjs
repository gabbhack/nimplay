module.exports = ({ test, assert, open, setSource, addFile, nim, nimony, packages }) => {
  const active = (page) => page.textContent('#file-tabs [aria-pressed=true]');
  const main = (page) => page.locator('#file-tabs').getByText('main.nim', { exact: true }).click();
  async function cursor(page, line, ch) {
    await page.evaluate(
      ({ line, ch }) => {
        const cm = document.querySelector('#editor .CodeMirror').CodeMirror;
        cm.setCursor({ line, ch });
        cm.focus();
      },
      { line, ch },
    );
  }
  async function command(page, name) {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
  }

  test('Navigation: F12 follows aliases, relative imports and exported names without running code', async (t) => {
    const page = await open(t);
    const requests = [];
    page.on('request', (request) => requests.push(request.url()));
    await setSource(page, 'import lib/greet as g\necho g.say_hello()');
    await addFile(page, 'words', 'const message* = "root"');
    await addFile(page, 'lib/words', 'const\n  message* = "local"');
    await addFile(page, 'lib/greet', 'from ./words import message\nproc sayHello*(): string = message');
    await main(page);
    await cursor(page, 1, 10);
    await page.keyboard.press('F12');
    assert.equal(await active(page), 'lib/greet.nim');
    const position = () =>
      page.evaluate(() => {
        const { line, ch } = document.querySelector('#editor .CodeMirror').CodeMirror.getCursor();
        return [line, ch];
      });
    assert.deepEqual(await position(), [1, 5]);
    await cursor(page, 1, 29);
    await command(page, 'definition');
    assert.equal(await active(page), 'lib/words.nim');
    assert.deepEqual(await position(), [1, 2]);
    await main(page);
    await cursor(page, 0, 12);
    await page.keyboard.press('F12');
    assert.equal(await active(page), 'lib/greet.nim');
    assert.ok(
      !requests.some(
        (url) => url.includes('/compilers/') || url.includes('/artifacts/') || url.includes('greet'),
      ),
    );
  });

  test('Navigation: overloads and competing imports offer a choice, private and unrelated names stay put', async (t) => {
    const page = await open(t);
    await setSource(page, 'import lib/[a, b]\nfrom c import other\necho foo(1)\necho hidden');
    await addFile(page, 'lib/a', 'proc foo*(x: int) = discard\nproc foo*(x: bool) = discard');
    await addFile(page, 'lib/b', 'proc foo*(x: string) = discard\nlet hidden = 1');
    await addFile(page, 'c', 'const hidden* = 2\nconst other* = 3');
    await main(page);
    await cursor(page, 2, 6);
    await page.keyboard.press('F12');
    assert.equal(await active(page), 'main.nim');
    assert.equal(await page.locator('#definitions > button').count(), 3);
    await page.getByText('proc foo*(x: bool) = discard', { exact: true }).click();
    assert.equal(await active(page), 'lib/a.nim');
    await main(page);
    await cursor(page, 3, 7);
    await page.keyboard.press('F12');
    assert.match(await page.textContent('#notice'), /No matching project definition/);
    assert.equal(await active(page), 'main.nim');
  });

  test('Navigation: graph follows project edges, ignores comments and strings, and handles cycles', async (t) => {
    const page = await open(t);
    await setSource(
      page,
      `import lib/[a,
  b], std/strutils, pkg/other
#[ nested #[ comment ]#
import other
]#
let example = """
import other
"""`,
    );
    await addFile(page, 'lib/a', 'include "../other.nim"');
    await addFile(page, 'lib/b', 'from a import value');
    await addFile(page, 'other', 'import lib/a');
    await main(page);
    await command(page, 'graph');
    const dialog = page.locator('#module-graph');
    await dialog.waitFor();
    assert.equal(await dialog.locator('.graph-canvas button').count(), 4);
    assert.equal(await dialog.locator('svg > path').count(), 5);
    assert.match(await dialog.locator('footer').textContent(), /Imports lib\/a.nim, lib\/b.nim ·/);
    await page.setViewportSize({ width: 320, height: 568 });
    const module = dialog.getByRole('button', { name: 'lib/a.nim' });
    await module.focus();
    assert.match(await dialog.locator('footer').textContent(), /Imports other.nim/);
    await page.keyboard.press('Enter');
    assert.equal(await active(page), 'lib/a.nim');
    assert.ok(await dialog.isHidden());
  });

  test('Navigation: library loads only selected source files on request and keeps the editor intact', async (t) => {
    const first = nim || nimony;
    const page = await open(t, '#v=' + first.id);
    const requests = [];
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (path.includes('/artifacts/')) requests.push(path.split('/').at(-1));
    });
    await setSource(page, 'import std/strutils\necho "private string"');
    await command(page, 'library');
    const dialog = page.locator('#standard-library');
    const version = dialog.getByLabel('Library version');
    assert.equal(await version.inputValue(), first.id);
    const series = new Map();
    for (const compiler of packages.filter((c) => c.engine === 'Nim')) {
      const key = compiler.revision ? 'devel' : compiler.version.split('.').slice(0, 2).join('.');
      if (!series.has(key)) series.set(key, compiler);
    }
    for (const compiler of [...series.values(), nimony].filter(Boolean)) {
      await version.selectOption(compiler.id);
      const parts = compiler === nimony ? ['stdlib.gz'] : ['nim.data', 'stdlib.json'];
      for (const file of parts) assert.ok(compiler.files[file], `${compiler.id} needs ${file}`);
      const size = parts.reduce((sum, file) => sum + compiler.files[file].size, 0);
      assert.ok((await dialog.textContent()).includes((size / 1e6).toFixed(1) + ' MB'));
      assert.deepEqual(requests, []);
      await dialog.getByRole('button', { name: 'Load sources' }).click();
      await dialog.getByLabel('Filter modules').fill('strutils');
      const path = compiler === nimony ? 'std/strutils.nim' : 'pure/strutils.nim';
      assert.equal(await dialog.getByLabel('Library module').inputValue(), path);
      assert.deepEqual(requests.splice(0).sort(), parts);
      const source = dialog.locator('.CodeMirror');
      assert.match(await source.evaluate((el) => el.CodeMirror.getValue()), /toUpperAscii/);
      assert.equal(await source.evaluate((el) => el.CodeMirror.getOption('readOnly')), true);
      if (compiler !== nimony) {
        await dialog.getByLabel('Filter modules').fill('system');
        assert.equal(await dialog.getByLabel('Library module').inputValue(), 'system.nim');
        assert.match(await source.evaluate((el) => el.CodeMirror.getValue()), /proc echo\*/);
      }
    }
    await dialog.getByRole('button', { name: 'Close' }).click();
    assert.ok(await dialog.isHidden());
    assert.equal(
      await page.locator('#editor .CodeMirror').evaluate((el) => el.CodeMirror.getValue()),
      'import std/strutils\necho "private string"',
    );
  });

  test(
    'Navigation: closing the standard library cancels an unfinished source download',
    { skip: !nim },
    async (t) => {
      const page = await open(t, '#v=' + nim.id);
      const path = '**/' + nim.files['nim.data'].sha256 + '/nim.data';
      let resume;
      const pending = new Promise((resolve) => {
        resume = resolve;
      });
      await page.route(path, async (route) => {
        await pending;
        await route.continue().catch(() => {});
      });
      await command(page, 'library');
      const started = page.waitForRequest(path);
      await page.click('.library-tools button');
      const request = await started;
      const cancelled = page.waitForEvent('requestfailed', (failed) => failed === request);
      try {
        await page.keyboard.press('Escape');
        await cancelled;
      } finally {
        resume();
      }
      assert.ok(await page.isHidden('#standard-library'));
    },
  );

  test(
    'Navigation: std/ opens a filtered library only after consent and rejects damaged metadata',
    { skip: !nim },
    async (t) => {
      const page = await open(t, '#v=' + nim.id);
      await setSource(page, 'import std/[strutils, tables]');
      await cursor(page, 0, 15);
      const dialog = page.locator('#standard-library');
      const load = dialog.getByRole('button', { name: 'Load sources' });
      await page.route(
        '**/stdlib.json',
        (route) =>
          route.fulfill({
            body: Buffer.alloc(nim.files['stdlib.json'].size),
          }),
        { times: 1 },
      );
      await page.keyboard.press('F12');
      await load.click();
      await dialog
        .getByRole('status')
        .filter({ hasText: /checksum mismatch/i })
        .waitFor();
      assert.equal(await dialog.locator('.CodeMirror').count(), 0);
      await load.click();
      assert.equal(await dialog.getByLabel('Filter modules').inputValue(), 'strutils');
      assert.equal(await dialog.getByLabel('Library module').inputValue(), 'pure/strutils.nim');
    },
  );
};
