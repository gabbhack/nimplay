const { mkdtemp, mkdir, writeFile, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { gzipSync } = require('node:zlib');
const { zipSync, unzipSync } = require('fflate');

async function reload(page) {
  await page.reload();
  await page.waitForSelector('#run:enabled');
}

async function download(page, selector) {
  const saved = page.waitForEvent('download');
  await page.click(selector);
  return readFile(await (await saved).path());
}

module.exports = ({ sharedProject, test, assert, open, run, source, setSource, addFile, packages }) => {
  test('Projects: local data remains accessible when the compiler catalog fails', async (t) => {
    const page = await open(t);
    await page.route('**/compilers/index.json', (route) => route.fulfill({ status: 404 }));
    await page.reload();
    await page.getByText('Compiler catalog unavailable.', { exact: false }).first().waitFor();
    await page.goto(page.url().split('#')[0] + '#b=ZWNobyAyNQ&flags=-d:release');
    await page.locator('#flags.active[title="-d:release"]').waitFor();
    assert.equal(await source(page), 'echo 25');
    const projects = page.getByRole('button', { name: 'Projects', exact: true });
    assert.ok(await projects.isEnabled());
    await page.keyboard.press('Control+k');
    assert.ok(await page.isVisible('#command-palette'));
    const commands = await page.locator('#command-list [role=option]').allTextContents();
    assert.ok(commands.includes('Share link'));
    assert.ok(commands.includes('Module dependency graph'));
    assert.doesNotMatch(
      commands.join(' '),
      /Duplicate first pane|Compare compilers|Find regression|Browse standard library/,
    );
    await page.keyboard.type('local projects');
    await page.keyboard.press('Enter');
    await page.locator('#project-name').waitFor();
    await page.click('#close-projects');
    await setSource(page, 'import std/strutils');
    await page.click('#editor');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('F12');
    assert.match(await page.textContent('#notice'), /Compiler catalog unavailable/);
  });

  test('Projects: check inherited flags before the compiler catalog loads', async (t) => {
    const flags = '-d:' + 'a'.repeat(300);
    const options = Buffer.from(JSON.stringify([{ flags }])).toString('base64url');
    const page = await open(t, `#v=${packages[0].id}&o=${options}`);
    await page.route('**/compilers/index.json', (route) => route.fulfill({ status: 404 }));
    await page.reload();
    await page.getByText('Compiler catalog unavailable.', { exact: false }).first().waitFor();
    await page.click('#flags');
    await page.fill('#compiler-flags', flags);
    await page.click('#apply-flags');
    assert.match(await page.textContent('#flag-error'), /512/);
    await page.click('#cancel-flags');
    await setSource(page, 'echo 42');
    await page.reload();
    await page.getByText('Compiler catalog unavailable.', { exact: false }).first().waitFor();
    assert.equal(await source(page), 'echo 42');
  });

  test('Projects: sync autosave across tabs without saving edits made while off', async (t) => {
    const page = await open(t);
    const other = await page.context().newPage();
    await other.goto(page.url());
    await other.click('#projects');
    await page.click('#projects');
    await other.uncheck('#autosave');
    await page.waitForSelector('#autosave:not(:checked)', { timeout: 3000 });
    await page.click('#close-projects');
    await setSource(page, 'echo "private"');
    await other.check('#autosave');
    await page.waitForSelector('#autosave:checked', { state: 'attached' });
    await page.click('#projects');
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage).includes('private'))));
    await page.click('#close-projects');
    await setSource(page, 'echo 42');
    await reload(page);
    assert.equal(await source(page), 'echo 42');
  });

  test('Projects: reloading an untouched start tab can restore a draft saved in another tab', async (t) => {
    const page = await open(t);
    const other = await page.context().newPage();
    await other.goto(page.url());
    await other.waitForSelector('#share:enabled');
    await setSource(other, 'echo 77');
    await other.click('#projects');
    await reload(page);
    assert.equal(await source(page), 'echo 77');
  });

  test('Projects: autosave on reload, named snapshots, cancelled replacements and opt-out', async (t) => {
    const page = await open(t);
    const original = await source(page);
    await setSource(page, 'import lib/helper');
    await addFile(page, 'lib/helper', 'echo "🌍"');
    await reload(page);
    assert.equal(await source(page), 'import lib/helper');
    await page.getByText('lib/helper.nim', { exact: true }).click();
    assert.equal(await source(page), 'echo "🌍"');
    await page.click('#projects');
    await page.fill('#project-name', 'Demo');
    await page.click('#save-project');
    await page.click('#close-projects');
    await setSource(page, 'echo "later"');
    await page.click('#projects');
    await page.fill('#project-name', 'Demo');
    page.once('dialog', (d) => d.dismiss());
    await page.click('#save-project');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Open Demo' }).click();
    await page.getByText('lib/helper.nim', { exact: true }).click();
    assert.equal(await source(page), 'echo "🌍"');
    await page.click('#projects');
    await page.uncheck('#autosave');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete Demo' }).click();
    assert.equal(await page.getByRole('button', { name: 'Open Demo' }).count(), 0);
    await page.click('#close-projects');
    await setSource(page, 'echo "private"');
    await reload(page);
    assert.equal(await source(page), original);
    assert.ok(!(await page.isChecked('#autosave')));
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage).includes('private'))));
  });

  test('Projects: restore drafts before a slow compiler catalog can overwrite new edits', async (t) => {
    const page = await open(t);
    await setSource(page, 'echo "draft"');
    let resume;
    const paused = new Promise((resolve) => {
      resume = resolve;
    });
    await page.route('**/compilers/index.json', async (route) => {
      await paused;
      await route.continue();
    });
    const requested = page.waitForRequest('**/compilers/index.json');
    await page.reload({ waitUntil: 'commit' });
    await requested;
    try {
      assert.equal(await source(page), 'echo "draft"');
      await page.click('#editor');
      await page.keyboard.press('Control+a');
      await page.keyboard.type('echo "new edits"');
    } finally {
      resume();
    }
    await page.waitForSelector('#run:enabled');
    assert.equal(await source(page), 'echo "new edits"');
    await page.keyboard.press('Control+z');
    assert.equal(await source(page), 'echo "draft"');
  });

  async function pausePackageStorage(page) {
    await page.addInitScript(() => {
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (...args) => {
        const request = open(...args);
        if (args[0] === 'nimplay-packages') {
          request.addEventListener(
            'success',
            (event) => {
              event.stopImmediatePropagation();
              window.resumeStorage = () => request.onsuccess(event);
            },
            { once: true },
          );
        }
        return request;
      };
    });
  }

  test('Projects: typing before the first restoration cannot be lost on reload', async (t) => {
    const first = await open(t);
    const page = await first.context().newPage();
    await pausePackageStorage(page);
    await page.goto(first.url() + '#b=ZWNobyAyMg');
    await page.waitForFunction(() => !!window.resumeStorage);
    const starter = await source(page);
    await page.click('#editor', { force: true });
    await page.keyboard.press('Control+a');
    await page.keyboard.type('echo 33');
    const before = await source(page);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await page.reload();
    await page.waitForFunction(() => !!window.resumeStorage);
    await page.evaluate(() => window.resumeStorage());
    await page.waitForSelector('#run:enabled');
    assert.equal(await source(page), before === starter ? 'echo 22' : before);
  });

  test('Projects: embedded navigation stays disabled while package storage opens', async (t) => {
    const first = await open(t);
    await setSource(first, 'echo 10');
    await first.click('#projects');
    const page = await first.context().newPage();
    await pausePackageStorage(page);
    await page.goto(first.url() + '?embed=1#b=ZWNobyAyMg');
    await page.waitForFunction(() => !!window.resumeStorage);
    const brand = page.locator('.brand');
    await brand.click({ force: true });
    await page.evaluate(() => window.resumeStorage());
    await page.waitForSelector('#run:enabled');
    assert.equal(page.context().pages().length, 2);
    assert.equal(await source(page), 'echo 22');
    await setSource(page, 'echo 33');
    const opened = page.context().waitForEvent('page');
    await brand.press('Enter');
    const full = await opened;
    await full.waitForSelector('#run:enabled');
    assert.equal(await source(full), 'echo 33');
    assert.equal(await full.evaluate(() => window.opener), null);
    await page.evaluate(() => {
      window.open = () => null;
    });
    await brand.click();
    await page.getByText(/Allow popups/).waitFor();
  });

  test('Projects: Share waits for the restored project and works without a catalog', async (t) => {
    const first = await open(t);
    const page = await first.context().newPage();
    await pausePackageStorage(page);
    await page.route('**/compilers/index.json', (route) => route.fulfill({ status: 404 }));
    await page.goto(first.url() + '#b=ZWNobyAyMg&v=2.4.4&f=check&p=kit');
    await page.waitForFunction(() => !!window.resumeStorage);
    assert.ok(await page.isDisabled('#share'));
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (value) => {
        window.copiedURL = value;
      };
      window.resumeStorage();
    });
    await page.getByText('Compiler catalog unavailable.', { exact: false }).first().waitFor();
    await page.click('#share');
    await page.waitForFunction(() => window.copiedURL);
    const project = await sharedProject(await page.evaluate(() => window.copiedURL));
    assert.equal(project.files.get('main.nim'), 'echo 22');
    assert.equal(project.selected[0].id, '2.4.4');
    assert.equal(project.selected[0].format, 'check');
    assert.deepEqual(project.packages, ['kit']);
  });

  test('Projects: cancelling the initial link keeps edits made while package storage opens', async (t) => {
    const first = await open(t);
    const page = await first.context().newPage();
    await pausePackageStorage(page);
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.goto(first.url() + '#b=ZWNobyAyMg');
    await page.waitForSelector('.CodeMirror');
    await setSource(page, 'echo 33');
    await page.waitForFunction(() => !!window.resumeStorage);
    await page.evaluate(() => window.resumeStorage());
    await page.waitForSelector('#run:enabled');
    assert.equal(page.url(), first.url());
    await page.click('#projects');
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem(history.state.nimplayDraft))?.source),
      'echo 33',
    );
    await page.click('#close-projects');
    await setSource(page, 'echo 44');
    await page.click('#projects');
    assert.equal(
      await page.evaluate(() => JSON.parse(localStorage.getItem(history.state.nimplayDraft))?.source),
      'echo 44',
    );
  });

  function pauseUnzip() {
    const Unzip = DecompressionStream;
    window.DecompressionStream = class {
      constructor(format) {
        const stream = new Unzip(format);
        const gate = new Promise((resolve) => {
          window.resumeUnzip = resolve;
        });
        this.writable = stream.writable;
        this.readable = stream.readable.pipeThrough(
          new TransformStream({
            async transform(chunk, controller) {
              await gate;
              controller.enqueue(chunk);
            },
          }),
        );
      }
    };
  }

  test('Projects: a superseded initial link cannot enable editing commands', async (t) => {
    const first = await open(t);
    const page = await first.context().newPage();
    const link = (source) =>
      first.url() + '#z=' + gzipSync(JSON.stringify({ source, modules: [] })).toString('base64url');
    await page.addInitScript(pauseUnzip);
    await page.goto(link('echo 11'));
    await page.waitForFunction(() => !!window.resumeUnzip);
    await page.evaluate(() => {
      window.resumeFirst = window.resumeUnzip;
    });
    await page.goto(link('echo 22'));
    await page.waitForFunction(() => window.resumeUnzip !== window.resumeFirst);
    await page.evaluate(() => window.resumeFirst());
    await page.keyboard.press('Control+k');
    assert.ok(await page.isDisabled('#commands'));
    assert.ok(await page.isHidden('#command-palette'));
    assert.ok(await page.isDisabled('#run'));
    await page.evaluate(() => window.resumeUnzip());
    await page.waitForSelector('#run:enabled');
    assert.ok(await page.isEnabled('#commands'));
    assert.equal(await source(page), 'echo 22');
  });

  test('Projects: Back and Forward invalidate an earlier decode of the same entry', async (t) => {
    const page = await open(t);
    const data = gzipSync(JSON.stringify({ source: 'echo 22', modules: [] })).toString('base64url');
    await page.evaluate(pauseUnzip);
    await page.goto(page.url() + '#z=' + data);
    await page.waitForFunction(() => !!window.resumeUnzip);
    await page.evaluate(() => {
      window.resumeFirst = window.resumeUnzip;
    });
    await page.goBack();
    await page.waitForSelector('#share:enabled');
    await page.goForward();
    await page.waitForFunction(() => window.resumeUnzip !== window.resumeFirst);
    await page.evaluate(() => window.resumeUnzip());
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 22');
    const preserved = await page.evaluate(async () => {
      const editor = document.querySelector('.CodeMirror').CodeMirror;
      const doc = editor.getDoc();
      window.resumeFirst();
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return doc === editor.getDoc();
    });
    assert.ok(preserved, 'the older decode replaced the active document');
  });

  test('Projects: Copy embed code waits for navigation to finish', async (t) => {
    const page = await open(t, '#b=ZWNobyAyMg');
    await page.evaluate(pauseUnzip);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (value) => {
        window.snippet = value;
      };
    });
    const data = gzipSync(JSON.stringify({ source: 'echo 1', modules: [] })).toString('base64url');
    await page.goto(page.url().split('#')[0] + '#z=' + data);
    await page.waitForFunction(() => !!window.resumeUnzip);
    assert.ok(await page.isDisabled('#share'));
    await page.keyboard.press('Control+k');
    await page.keyboard.type('embed');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#notice:not([hidden])');
    assert.equal(await page.evaluate(() => window.snippet), undefined);
    await page.evaluate(() => window.resumeUnzip());
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 1');
  });

  test('Projects: edits during initial decompression cannot replace the draft being restored', async (t) => {
    const data = gzipSync(JSON.stringify({ source: 'echo 1', modules: [] })).toString('base64url');
    const page = await open(t, '#z=' + data);
    await setSource(page, 'echo 2');
    await page.click('#projects');
    const key = await page.evaluate(() => history.state.nimplayDraft);
    await page.addInitScript(pauseUnzip);
    await page.reload();
    await page.waitForFunction(() => !!window.resumeUnzip);
    await setSource(page, 'echo 3');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), key);
    page.once('dialog', (dialog) => dialog.accept());
    await page.evaluate(() => window.resumeUnzip());
    await page.waitForSelector('#run:enabled');
    assert.equal(await source(page), 'echo 2');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), key);
  });

  test('Projects: cancelling a compressed link preserves edits made during decoding', async (t) => {
    const page = await open(t, '#b=ZWNobyAx');
    const original = page.url();
    const data = gzipSync(JSON.stringify({ source: 'echo 2', modules: [] })).toString('base64url');
    await page.evaluate(() => {
      window.addEventListener(
        'hashchange',
        () => document.querySelector('.CodeMirror').CodeMirror.setValue('echo 3'),
        { once: true },
      );
    });
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.goto(original.split('#')[0] + '#z=' + data);
    await page.waitForURL(original);
    assert.equal(await source(page), 'echo 3');
    await reload(page);
    assert.equal(await source(page), 'echo 3');
  });

  for (const timing of ['before', 'during']) {
    test(`Projects: Back restores pending edits when another tab saves ${timing} typing`, async (t) => {
      const page = await open(t);
      const base = page.url();
      await setSource(page, 'echo 10');
      await page.click('#projects');
      await page.click('#close-projects');
      const other = await page.context().newPage();
      await other.goto(base);
      await other.waitForSelector('#run:enabled');
      assert.equal(await source(other), 'echo 10');
      if (timing === 'during') await setSource(page, 'echo 11');
      await setSource(other, 'echo 20');
      await other.click('#projects');
      page.once('dialog', (dialog) => dialog.accept());
      if (timing === 'before') await setSource(page, 'echo 11');
      await page.goto(base + '#b=ZWNobyAyMg');
      await page.waitForFunction(
        () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 22',
      );
      await page.goBack();
      await page.waitForFunction(
        () => document.querySelector('.CodeMirror').CodeMirror.getValue() !== 'echo 22',
      );
      assert.equal(await source(page), 'echo 11');
      await reload(other);
      assert.equal(await source(other), 'echo 20');
    });
  }

  test('Projects: settings do not consume the 8 MiB ZIP source allowance', async (t) => {
    const page = await open(t);
    await page.click('#projects');
    await page.uncheck('#autosave');
    const zip = zipSync({
      'nimplay.json': Buffer.from(JSON.stringify({ flags: '', selected: [], packages: [] })),
      'main.nim': Buffer.from('echo 1'),
      'large.nim': Buffer.alloc(8 * 1024 * 1024 - 6, 32),
    });
    await page.setInputFiles('#project-file', {
      name: 'large.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zip),
    });
    await page.waitForSelector('#project-manager', { state: 'hidden' });
    assert.equal(await source(page), 'echo 1');
    await page.click('#projects');
    assert.equal(unzipSync(await download(page, '#export-zip'))['large.nim'].length, 8 * 1024 * 1024 - 6);
  });

  test('Projects: opening and editing a shared link preserves the previous local draft', async (t) => {
    const page = await open(t);
    const base = page.url();
    await setSource(page, 'echo "local"');
    page.once('dialog', (d) => d.accept());
    await page.goto(base + '#b=' + Buffer.from('echo "shared"').toString('base64url'));
    await page.waitForFunction(
      () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo "shared"',
    );
    await setSource(page, 'echo "edited"');
    await reload(page);
    assert.equal(await source(page), 'echo "edited"');
    const fresh = await page.context().newPage();
    await fresh.goto(base);
    await fresh.waitForSelector('#run:enabled');
    assert.equal(await source(fresh), 'echo "local"');
  });

  test('Projects: a malformed initial link falls back to local draft restoration and autosave', async (t) => {
    const invalid = '#b=&p=pkg@invalid';
    const page = await open(t, invalid);
    assert.equal(new URL(page.url()).hash, '');
    await setSource(page, 'echo "local"');
    await page.click('#projects');
    const fresh = await page.context().newPage();
    await fresh.goto(page.url() + invalid);
    await fresh.waitForSelector('#run:enabled');
    assert.equal(await source(fresh), 'echo "local"');
    await setSource(fresh, 'echo "edited"');
    await reload(fresh);
    assert.equal(await source(fresh), 'echo "edited"');
  });

  test('Projects: Back and Forward restore drafts when a named project reuses the same URL', async (t) => {
    const page = await open(t);
    const base = page.url();
    page.on('dialog', (dialog) => dialog.accept());
    await setSource(page, 'echo 11');
    await page.click('#projects');
    await page.click('#close-projects');
    const first = await page.evaluate(() => history.state.nimplayDraft);
    await page.goto(base + '#b=ZWNobyAyMg');
    const waitForSource = (text) =>
      page.waitForFunction(
        (value) => document.querySelector('.CodeMirror').CodeMirror.getValue() === value,
        text,
        { timeout: 3000 },
      );
    await waitForSource('echo 22');
    await page.click('#projects');
    await page.fill('#project-name', 'Second');
    await page.click('#save-project');
    await page.click('#close-projects');
    await page.click('#projects');
    await page.getByRole('button', { name: 'Open Second' }).click();
    assert.equal(page.url(), base);
    const second = await page.evaluate(() => history.state.nimplayDraft);
    assert.notEqual(first, second);
    await setSource(page, 'echo 23');
    await page.goBack();
    await waitForSource('echo 11');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), first);
    await page.goForward();
    await waitForSource('echo 23');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), second);
  });

  test('Projects: Back and Forward restore entry drafts across reload and tolerate deletion and opt-out', async (t) => {
    const page = await open(t, '#b=ZWNobyAxMA');
    const first = page.url(),
      second = first.split('#')[0] + '#b=ZWNobyAyMA';
    const edit = async (text) => {
      await setSource(page, text);
      await page.waitForFunction(() => localStorage.getItem(history.state?.nimplayDraft));
      await reload(page);
      assert.equal(await source(page), text);
      return page.evaluate(() => history.state.nimplayDraft);
    };
    const a = await edit('echo 11');
    await page.goto(second);
    await page.waitForFunction(
      () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 20',
    );
    const b = await edit('echo 22');
    assert.notEqual(a, b);
    await page.goBack();
    await page.waitForURL(first);
    assert.equal(await source(page), 'echo 11');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), a);
    await page.goForward();
    await page.waitForURL(second);
    assert.equal(await source(page), 'echo 22');
    await page.evaluate((id) => localStorage.removeItem(id), a);
    await page.goBack();
    assert.equal(await source(page), 'echo 10');
    await page.click('#projects');
    await page.uncheck('#autosave');
    await page.click('#close-projects');
    await page.goForward();
    assert.equal(await source(page), 'echo 20');
    assert.equal(await page.evaluate((id) => JSON.parse(localStorage.getItem(id)).source, b), 'echo 22');
  });

  const nim = packages.find((c) => c.engine === 'Nim');
  test(
    'Projects: protect pane changes and allow navigation after reverting them',
    { skip: !nim },
    async (t) => {
      const page = await open(t, `#b=ZWNobyAyMg&v=${nim.id}&f=check`);
      const original = page.url();
      const next = original.split('#')[0] + '#b=ZWNobyAx';
      await page.click('#projects');
      await page.uncheck('#autosave');
      await page.click('#close-projects');
      let prompts = 0;
      page.on('dialog', (dialog) => {
        prompts++;
        return dialog.dismiss();
      });
      async function cancel() {
        const before = prompts;
        await page.goto(next);
        await page.waitForURL(original);
        assert.equal(prompts, before + 1);
        assert.equal(await source(page), 'echo 22');
      }
      await page.selectOption('.format', 'c');
      await page.click('.duplicate');
      await cancel();
      assert.deepEqual(await page.locator('.format').evaluateAll((list) => list.map((el) => el.value)), [
        'c',
        'c',
      ]);
      await page.locator('.close').last().click();
      await cancel();
      await page.selectOption('.format', 'check');
      await page.click('.duplicate');
      await cancel();
      await page.locator('.close').first().click();
      const other = packages.find((c) => c !== nim && c.formats.includes('check'));
      if (other) {
        await page.selectOption('.compiler', other.id);
        await cancel();
        await page.selectOption('.compiler', nim.id);
      }
      const before = prompts;
      await page.goto(next);
      await page.waitForFunction(
        () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 1',
      );
      assert.equal(prompts, before);
    },
  );

  test('Projects: removing a saved pane needs confirmation', async (t) => {
    const id = packages[0].id;
    const page = await open(t, `#b=ZWNobyAyMg&v=${id},${id}`);
    await page.locator('.close').first().click();
    let prompt;
    page.once('dialog', (dialog) => {
      prompt = dialog.message();
      return dialog.accept();
    });
    await page.goto(page.url().split('#')[0] + '#b=ZWNobyAx');
    await page.waitForFunction(
      () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 1',
    );
    assert.match(prompt, /Discard unsaved changes/);
  });

  const llvm = packages.filter((p) => p.formats.includes('llvm'));
  test(
    'Projects: Compare keeps LLVM when every compatible compiler is in use',
    { skip: !llvm.length || llvm.length >= 6 },
    async (t) => {
      const page = await open(t, `#v=${llvm[0].id}&f=llvm`);
      for (let i = 0; i < llvm.length; i++) await page.click('#compare');
      assert.equal(await page.locator('.format').count(), llvm.length + 1);
      assert.equal(await page.locator('.format').last().inputValue(), 'llvm');
      assert.ok(await page.isEnabled('#run'));
    },
  );

  test('Projects: preserve unavailable compiler and format choices through autosave until resolved', async (t) => {
    const page = await open(t);
    const id = packages.find((p) => p.id === '2.2.16')?.id || packages[0].id;
    const format = id === '2.2.16' ? 'nif' : 'future';
    const selected = [
      [id, format],
      ['missing', 'c'],
    ];
    await page.goto(page.url() + `#v=${id},missing&f=${format},c`);
    await page.waitForSelector('#run:disabled');
    const compilers = page.locator('.compiler'),
      formats = page.locator('.format');
    assert.equal(await formats.first().inputValue(), format);
    assert.equal(await compilers.last().inputValue(), 'missing');
    assert.ok(await page.isDisabled('#run'));
    assert.equal(await page.locator('.single:disabled').count(), 2);
    assert.match(await page.locator('.load-error').first().innerText(), /choose.*format/i);
    assert.match(await page.locator('.load-error').last().innerText(), /missing.*choose.*compiler/i);
    await setSource(page, 'echo 42');
    await page.keyboard.press('Control+Enter');
    await page.click('#projects');
    const draft = await page.evaluate(() => JSON.parse(localStorage.getItem(history.state.nimplayDraft)));
    assert.deepEqual(
      draft.selected.map((p) => [p.id, p.format]),
      selected,
    );
    await page.reload();
    await page.waitForSelector('.compiler');
    assert.equal(await formats.first().inputValue(), format);
    await compilers.last().selectOption(id);
    assert.ok(await page.isDisabled('#run'));
    assert.equal(await formats.last().inputValue(), 'c');
    await formats.first().selectOption('js');
    await page.waitForSelector('#run:enabled');
    assert.deepEqual(await page.locator('.load-error').allTextContents(), ['', '']);
    assert.equal(await page.locator('.single:enabled').count(), 2);
  });

  test('Projects: ZIP refuses lossy Unicode conversion and JSON preserves the source', async (t) => {
    const page = await open(t);
    await addFile(page, 'helper', 'echo "\ud800"');
    await page.click('#projects');
    await page.click('#export-zip');
    await page.locator('#project-status').filter({ hasText: 'Use JSON' }).waitFor();
    const state = JSON.parse(await download(page, '#export-json'));
    assert.deepEqual(state.modules, [['helper.nim', 'echo "\ud800"']]);
  });

  test('Projects: ZIP and JSON round-trip the files, package pins and compiler settings', async (t) => {
    const page = await open(t, '#b=&flags=-d:demo');
    const requests = [];
    page.on('request', (req) => {
      if (req.url().startsWith('https:')) requests.push(req.url());
    });
    await page.click('#projects');
    const state = JSON.parse(await download(page, '#export-json'));
    state.source = 'import lib/helper';
    state.modules = [['lib/helper.nim', 'echo "Hello 🌍"']];
    state.packages = ['demo', 'common@v1.2.3-rc.1'];
    state.locks = { demo: 'a'.repeat(40), common: 'b'.repeat(40) };
    await page.setInputFiles('#project-file', {
      name: 'project.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(state)),
    });
    await page.waitForSelector('#project-manager', { state: 'hidden' });
    await page.click('#projects');
    const zip = await download(page, '#export-zip');
    const files = unzipSync(zip);
    const read = (name) => Buffer.from(files[name]).toString();
    assert.match(read('nimplay.nimble'), /requires "demo"/);
    assert.match(read('nimplay.nimble'), /requires "common#v1\.2\.3-rc\.1"/);
    assert.match(read('nimplay.nimble'), /bin = @\["main"\]/);
    assert.deepEqual(JSON.parse(read('nimplay.json')).locks, state.locks);
    assert.equal(read('lib/helper.nim'), 'echo "Hello 🌍"');
    await page.click('#close-projects');
    await setSource(page, 'echo "later"');
    await page.click('#projects');
    const upload = (buffer) =>
      page.setInputFiles('#project-file', { name: 'demo.zip', mimeType: 'application/zip', buffer });
    await upload(Buffer.from(zipSync({ 'main.nim': Buffer.from('bad'), '../bad.nim': Buffer.from('') })));
    await page.locator('#project-status').filter({ hasText: 'Invalid project path' }).waitFor();
    assert.equal(await source(page), 'echo "later"');
    page.once('dialog', (d) => d.accept());
    await upload(zip);
    await page.waitForSelector('#project-manager', { state: 'hidden' });
    assert.equal(await source(page), state.source);
    await page.click('#projects');
    assert.deepEqual(JSON.parse(await download(page, '#export-json')), state);
    assert.deepEqual(requests, []);
  });

  test('Projects: Chromium directory drop, file tree and keyboard-accessible folder picker', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'nimplay-'));
    t.after(() => rm(root, { force: true, recursive: true }));
    await mkdir(join(root, 'lib'));
    await writeFile(join(root, 'main.nim'), 'import lib/helper');
    await writeFile(join(root, 'README.md'), 'ignored');
    for (const name of ['helper', 'other', 'third', 'fourth', 'fifth']) {
      await writeFile(join(root, 'lib', name + '.nim'), 'echo "' + name + '"');
    }
    const page = await open(t);
    const client = await page.context().newCDPSession(page);
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await client.send('Input.dispatchDragEvent', {
        type,
        x: 120,
        y: 180,
        data: { items: [], files: [root], dragOperationsMask: 1 },
      });
    }
    await page.locator('#file-tabs button').filter({ hasText: '6 files' }).click();
    await page.click('#file-tree [title="lib/helper.nim"]');
    assert.equal(await source(page), 'echo "helper"');
    await writeFile(join(root, 'main.nim'), 'echo "folder"');
    await page.click('#projects');
    await page.setInputFiles('#folder-file', root);
    await page.waitForSelector('#project-manager', { state: 'hidden' });
    assert.equal(await source(page), 'echo "folder"');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.click('#file-tabs button');
    assert.equal(await page.locator('#file-tree details').count(), 1);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
  });
  // No pinned panes, so the installed catalog supplies the default compilers.
  const compact = '#c=1.S2-c1C1jQD3fE7ypjwsyfw5MJErArmEo8OR-yEpGLgA';
  const sample = 'import std/strutils\necho "abc".toUpperAscii\n';
  for (const timing of ['with autosave off', 'during codec loading']) {
    test('Share retry protects changes made ' + timing, async (t) => {
      const page = await open(t);
      const original = page.url();
      const pending = Promise.withResolvers();
      await page.route('**/compilers/fflate.js', pending.resolve);
      if (timing === 'with autosave off') {
        await page.click('#projects');
        await page.uncheck('#autosave');
        await page.click('#close-projects');
        await setSource(page, 'echo "unsaved"');
      }
      await page.goto(original + compact);
      const route = await pending.promise;
      if (timing === 'during codec loading') await setSource(page, 'echo "unsaved"');
      await route.abort();
      let question = '';
      page.once('dialog', async (dialog) => {
        question = dialog.message();
        await dialog.dismiss();
      });
      await page.getByRole('button', { name: 'Reload to retry' }).click();
      assert.match(question, /discard unsaved changes/i);
      await page.waitForURL(original);
      await page.waitForSelector('#share:enabled');
      assert.equal(await source(page), 'echo "unsaved"');
      assert.ok(await page.getByRole('alert').isHidden());
      if (timing === 'during codec loading') {
        await reload(page);
        assert.equal(await source(page), 'echo "unsaved"');
      }
    });
  }

  test('Share saves edits to the previous draft on codec failure and ordinary reload', async (t) => {
    const page = await open(t);
    const base = page.url();
    await setSource(page, 'echo 10');
    await page.click('#projects');
    await page.click('#close-projects');
    const key = await page.evaluate(() => history.state.nimplayDraft);
    const saved = () => page.evaluate((id) => JSON.parse(localStorage.getItem(id)).source, key);
    assert.equal(await saved(), 'echo 10');
    const pending = Promise.withResolvers();
    await page.route('**/compilers/fflate.js', pending.resolve);
    await page.goto(base + compact);
    const route = await pending.promise;
    await setSource(page, 'echo 11');
    await route.abort();
    await page.getByRole('alert').waitFor();
    assert.equal(await saved(), 'echo 11');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), undefined);
    await setSource(page, 'echo 12');
    await page.unroute('**/compilers/fflate.js');
    await reload(page);
    assert.equal(await source(page), sample);
    assert.equal(await saved(), 'echo 12');
    await page.goBack();
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 12');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), key);
  });

  for (const removed of [false, true]) {
    const previous = removed ? 'after draft deletion' : 'without a prior draft';
    test(`Share restores the first edit ${previous} on Back after a failed link and reload`, async (t) => {
      const page = await open(t, '#b=ZWNobyAxMA');
      const original = page.url();
      assert.equal(await source(page), 'echo 10');
      if (removed) {
        await setSource(page, 'echo 33');
        await page.click('#projects');
        page.once('dialog', (dialog) => dialog.accept());
        await page.getByRole('button', { name: /Delete Draft/ }).click();
        await page.click('#close-projects');
      }
      assert.deepEqual(
        await page.evaluate(() =>
          Object.keys(localStorage).filter((key) => key.startsWith('nimplay:draft:')),
        ),
        [],
      );
      const pending = Promise.withResolvers();
      await page.route('**/compilers/fflate.js', pending.resolve);
      await page.goto(original.split('#')[0] + compact);
      const route = await pending.promise;
      await setSource(page, 'echo 11');
      await route.abort();
      await page.getByRole('alert').waitFor();
      await page.unroute('**/compilers/fflate.js');
      await reload(page);
      assert.equal(await source(page), sample);
      await page.goBack();
      await page.waitForURL(original);
      await page.waitForSelector('#share:enabled');
      assert.equal(await source(page), 'echo 11');
      await page.goForward();
      await page.waitForSelector('#share:enabled');
      assert.equal(await source(page), sample);
    });
  }

  test('Share retry asks before discarding settings and reloads on confirmation', async (t) => {
    const page = await open(t);
    await page.click('#flags');
    await page.fill('#compiler-flags', '-d:local');
    await page.click('#apply-flags');
    await page.route('**/compilers/fflate.js', (route) => route.abort());
    await page.goto(page.url() + compact);
    await page.getByRole('alert').waitFor();
    await page.unroute('**/compilers/fflate.js');
    let confirmed = false;
    page.once('dialog', async (dialog) => {
      confirmed = dialog.type() === 'confirm';
      await dialog.accept();
    });
    await page.getByRole('button', { name: 'Reload to retry' }).click();
    await page.waitForSelector('#share:enabled');
    assert.ok(confirmed);
    assert.equal(await source(page), sample);
    assert.equal(new URL(page.url()).hash, compact);
  });

  test('Share restores the current entry draft when the codec is offline', async (t) => {
    const page = await open(t, compact);
    await setSource(page, 'echo "edited"');
    await page.click('#projects');
    const key = await page.evaluate(() => history.state.nimplayDraft);
    await page.route('**/compilers/fflate.js', (route) => route.abort());
    await page.reload();
    await page.waitForSelector('#run:enabled, .notice[role=alert]');
    assert.equal(await source(page), 'echo "edited"');
    assert.equal(await page.evaluate(() => history.state.nimplayDraft), key);
    assert.equal(new URL(page.url()).hash, compact);
    assert.ok(await page.isEnabled('#share'));
    assert.ok(await page.getByRole('alert').isHidden());
  });

  async function dropProject(page) {
    await page.evaluate(() => {
      const project = { source: 'echo 71', modules: [], flags: '', selected: [], packages: [] };
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([JSON.stringify(project)], 'project.json'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    });
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 71');
    assert.ok(await page.getByRole('alert').isHidden());
  }

  test('Share completes startup after a dropped project replaces a missing codec', async (t) => {
    const first = await open(t);
    const page = await first.context().newPage();
    await page.route('**/compilers/fflate.js', (route) => route.abort());
    await page.goto(first.url() + compact);
    await page.getByRole('alert').waitFor();
    await dropProject(page);
    await page.waitForSelector('#run:enabled');
    assert.ok(await page.isEnabled('#commands'));
    assert.equal(new URL(page.url()).hash, '');
  });

  test('Share keeps drafts separate when an import replaces a failed link', async (t) => {
    const page = await open(t);
    page.on('dialog', (dialog) => dialog.accept());
    const base = page.url();
    const entry = () => page.evaluate(() => history.state);
    await setSource(page, 'echo 11');
    await page.click('#projects');
    await page.click('#close-projects');
    const first = await entry();
    await page.route('**/compilers/fflate.js', (route) => route.abort());
    await page.goto(base + compact);
    await page.getByRole('alert').waitFor();
    await dropProject(page);
    const second = await entry();
    assert.equal(page.url(), base);
    assert.notEqual(first.nimplayDraft, second.nimplayDraft);
    await page.goBack();
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 11');
    assert.deepEqual(await entry(), first);
    await setSource(page, 'echo 12');
    await page.goForward();
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 71');
    assert.deepEqual(await entry(), second);
    await page.goBack();
    await page.waitForSelector('#share:enabled');
    assert.equal(await source(page), 'echo 12');
  });

  test('Share restores the local draft if the codec request stalls', async (t) => {
    const page = await open(t, compact);
    await setSource(page, 'echo "draft"');
    await page.click('#projects');
    await page.clock.install();
    const pending = Promise.withResolvers();
    await page.route('**/compilers/fflate.js', pending.resolve);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const route = await pending.promise;
    await page.clock.fastForward(11000);
    await page.waitForSelector('#share:enabled', { timeout: 2000 });
    assert.equal(await source(page), 'echo "draft"');
    assert.equal(new URL(page.url()).hash, compact);
    await route.abort();
  });

  test('Share uses a compatible link when the dictionary request stalls', async (t) => {
    const page = await open(t);
    await page.clock.install();
    const pending = Promise.withResolvers();
    await page.route('**/assets/share-v1-*.js', pending.resolve);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (value) => {
        window.copiedURL = value;
      };
    });
    await setSource(page, sample);
    await page.click('#share');
    const route = await pending.promise;
    await page.clock.fastForward(11000);
    await page.waitForFunction(() => window.copiedURL, undefined, { timeout: 2000 });
    const url = new URL(await page.evaluate(() => window.copiedURL));
    assert.match(url.hash, /^#[bz]=/);
    assert.equal((await sharedProject(url)).files.get('main.nim'), sample);
    await route.continue();
  });

  async function delayShare(page, action = 'Share') {
    const pending = Promise.withResolvers();
    await page.route('**/compilers/fflate.js', pending.resolve);
    await page.evaluate(() => {
      window.copies = [];
      navigator.clipboard.writeText = async (value) => window.copies.push(value);
    });
    if (action === 'Share') await page.click('#share');
    else {
      await page.keyboard.press('Control+k');
      await page.keyboard.type('embed');
      await page.keyboard.press('Enter');
    }
    const route = await pending.promise;
    return async (expectedWrites = 1) => {
      if (expectedWrites) await page.waitForFunction(() => window.copies.length);
      await route.continue();
      const copies = await page.evaluate(async () => {
        await import(new URL('compilers/fflate.js', document.baseURI).href);
        await new Promise(requestAnimationFrame);
        return window.copies;
      });
      assert.equal(copies.length, expectedWrites);
      return copies[0];
    };
  }

  for (const action of ['Share', 'Copy embed code']) {
    test('Share ignores an older ' + action + ' after a newer Shift-click', async (t) => {
      const page = await open(t);
      await setSource(page, sample);
      const release = await delayShare(page, action);
      await setSource(page, 'echo "newer"');
      await page.click('#share', { modifiers: ['Shift'] });
      const link = await release();
      assert.match(new URL(link).hash, /^#[bz]=/);
      assert.equal((await sharedProject(link)).files.get('main.nim'), 'echo "newer"');
    });
  }

  for (const [action, key] of [
    ['copy', 'c'],
    ['cut', 'x'],
  ]) {
    test('Share cannot overwrite a native editor ' + action, async (t) => {
      const page = await open(t);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await setSource(page, 'echo 42');
      const release = await delayShare(page);
      await page.click('#editor');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+' + key);
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'echo 42');
      await release(0);
      assert.equal(await source(page), action === 'cut' ? '' : 'echo 42');
    });
  }

  test('Share cannot overwrite copied output', { skip: !nim }, async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await setSource(page, 'echo 42');
    await run(page);
    const release = await delayShare(page);
    await page.click('.copy');
    assert.equal(await release(), '42\n');
  });

  const checks = packages.filter((c) => c.engine === 'Nim' && !c.revision && c.formats.includes('check'));
  test('Share cannot overwrite a copied regression report', { skip: checks.length < 2 }, async (t) => {
    const page = await open(t);
    await setSource(page, 'echo 42');
    // Keep the codec deadline independent of the time taken by the two compilers.
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1000);
    const release = await delayShare(page);
    await page.click('#regression');
    await page.selectOption('#regression-from', checks[1].id);
    await page.selectOption('#regression-to', checks[0].id);
    await page.click('#regression-start');
    await page.click('#regression-copy', { timeout: 60000 });
    await page.clock.resume();
    assert.match(await release(), /\[Open in NimPlay\]/);
  });

  test('Share terminates a silent worker and copies the gzip fallback', async (t) => {
    const page = await open(t);
    await page.clock.install();
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (value) => {
        window.copiedURL = value;
      };
      window.Worker = class extends EventTarget {
        postMessage() {
          window.started = true;
          queueMicrotask(() => this.dispatchEvent(new Event('error')));
        }
        terminate() {
          window.terminated = true;
        }
      };
    });
    const text = 'echo "slow"\n'.repeat(14000);
    await setSource(page, text);
    await page.click('#share');
    await page.waitForFunction(() => window.started);
    await page.clock.fastForward(11000);
    assert.ok(await page.evaluate(() => window.terminated));
    const link = new URL(await page.evaluate(() => window.copiedURL));
    assert.ok(link.hash.startsWith('#z='));
    assert.ok((await sharedProject(link)).files.get('main.nim') === text);
  });

  for (const asset of ['**/compilers/fflate.js', '**/assets/share-v1-*.js']) {
    test('Share preserves the URL for reload when the browser cannot load ' + asset, async (t) => {
      const first = await open(t);
      await setSource(first, 'echo "draft"');
      await first.click('#projects');
      const page = await first.context().newPage();
      await page.route(asset, (route) => route.abort());
      await page.goto(first.url() + compact);
      await page.getByRole('alert').waitFor();
      assert.equal(new URL(page.url()).hash, compact);
      assert.ok(await page.isDisabled('#share'));
      assert.match(await page.getByRole('alert').textContent(), /reload/i);
      await page.unroute(asset);
      await page.getByRole('button', { name: 'Reload to retry' }).click();
      await page.waitForSelector('#run:enabled');
      assert.equal(await source(page), sample);
      await reload(first);
      assert.equal(await source(first), 'echo "draft"');
    });
  }

  test('Share keeps the previous draft when going Back after a missing codec', async (t) => {
    const page = await open(t);
    await page.route('**/compilers/fflate.js', (route) => route.abort());
    await setSource(page, 'echo "pending"');
    await page.goto(page.url() + compact);
    await page.getByRole('alert').waitFor();
    await page.goBack();
    await page.waitForSelector('#share:enabled');
    assert.ok(await page.getByRole('alert').isHidden());
    assert.equal(await source(page), 'echo "pending"');
    await reload(page);
    assert.equal(await source(page), 'echo "pending"');
  });

  test('Share works without URLSearchParams.size', async (t) => {
    const first = await open(t);
    const page = await first.context().newPage();
    await page.addInitScript(() => {
      delete URLSearchParams.prototype.size;
    });
    await page.goto(first.url() + compact);
    await page.waitForSelector('#run:enabled');
    assert.equal(new URL(page.url()).hash, compact);
    assert.equal(await source(page), sample);
  });

  test('Share compresses large projects in a worker and restores the original text', async (t) => {
    const page = await open(t);
    const text = 'echo "hello!"\n'.repeat(22000);
    await setSource(page, text);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    const worker = page.waitForEvent('worker');
    await page.click('#share');
    await worker;
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.ok(link.hash.startsWith('#c=1.'));
    const project = await sharedProject(link);
    assert.ok(project.files.get('main.nim') === text);
  });

  for (const blocked of ['codec', 'worker']) {
    test('Share falls back to gzip when the browser blocks the ' + blocked, async (t) => {
      const page = await open(t);
      if (blocked === 'codec') await page.route('**/compilers/fflate.js', (route) => route.abort());
      else
        await page.evaluate(() => {
          delete window.Worker;
        });
      await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
      const text = 'echo "offline"\n'.repeat(blocked === 'worker' ? 10000 : 100);
      await setSource(page, text);
      await page.click('#share');
      await page.waitForSelector('#notice:not([hidden])');
      assert.equal(await page.textContent('#notice'), 'Link copied');
      const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
      assert.ok(link.hash.startsWith('#z='));
      assert.ok((await source(await open(t, link.hash))) === text);
    });
  }

  test('Share compresses project data and restores it without fetching external code', async (t) => {
    const page = await open(t);
    const text = '# Nim 🌍\n'.repeat(1000);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await setSource(page, text);
    await addFile(page, 'lib/message', 'echo 42');
    await page.click('#input');
    await page.locator('#inputs textarea').first().fill('input');
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.ok(url.hash.startsWith('#c=1.') && url.hash.length < 1000);
    const recipient = await open(t, url.hash);
    assert.equal(await source(recipient), text);
    await recipient.getByText('lib/message.nim', { exact: true }).click();
    assert.equal(await source(recipient), 'echo 42');
    assert.equal(await recipient.locator('#inputs textarea').first().inputValue(), 'input');
    await setSource(recipient, 'echo 43');
    for (const bad of ['#z=invalid', '#c=1.invalid', '#c=2.invalid', url.hash + '&v=2.4.4']) {
      await recipient.goto(url.origin + '/' + bad);
      await recipient.waitForURL(url.href);
      assert.equal(await source(recipient), 'echo 43');
    }
  });
};
