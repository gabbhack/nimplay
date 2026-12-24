const { readFile } = require('node:fs/promises');

module.exports = ({ test, assert, open, run, setSource, nim, nimony }) => {
  test('WASM builds a downloadable binary without executing the program or loading WABT', async (t) => {
    const engines = [nim, nimony].filter(Boolean);
    const page = await open(t, `#v=${engines.map((c) => c.id)}&f=${engines.map(() => 'wasm')}`);
    const requests = [];
    page.on('request', (request) => requests.push(request.url()));
    await setSource(
      page,
      'when not declared(echo): import std/syncio\nvar items = [10, 20]\nvar i = 2\necho items[i]',
    );
    await run(page);
    for (const pane of await page.locator('article').all()) {
      const saved = page.waitForEvent('download');
      await pane.locator('.download-wasm').click();
      const bytes = await readFile(await (await saved).path());
      assert.ok(WebAssembly.validate(bytes));
      assert.equal(await pane.locator('.result').textContent(), `Built main.wasm (${bytes.length} bytes).\n`);
      assert.doesNotMatch(await pane.locator('.wasm-bar span').textContent(), /Run/);
    }
    assert.ok(!requests.some((url) => url.includes('/wabt/')));
    if (nimony) {
      await page.click('#manage');
      const row = page.locator('#inventory .entry').filter({ hasText: 'Nimony' }).first();
      assert.match(await row.locator('span').textContent(), /^Downloaded · /);
    }
  });

  test('WAT disassembles the downloadable module without starting it', async (t) => {
    const engines = [nim, nimony].filter(Boolean);
    const page = await open(t, `#v=${engines.map((c) => c.id)}&f=${engines.map(() => 'wat')}`);
    await setSource(
      page,
      'when not declared(echo): import std/syncio\nvar items = [10, 20]\nvar i = 2\necho items[i]',
    );
    await run(page);
    const wabt = await require('wabt')();
    for (const [i, engine] of engines.entries()) {
      const pane = page.locator('article').nth(i);
      const wat = await pane.locator('.result code').textContent();
      assert.match(wat, /^\(module/);
      assert.match(wat, /\(export "_start"/);
      const timings = await pane.locator('.wasm-bar span').textContent();
      assert.match(timings, /Compile \d/);
      assert.doesNotMatch(timings, /Run/);

      const saved = page.waitForEvent('download');
      await pane.locator('.download-wasm').click();
      const bytes = await readFile(await (await saved).path());
      const module = await WebAssembly.compile(bytes);
      const decoded = wabt.readWasm(bytes, { readDebugNames: true });
      decoded.applyNames();
      assert.ok(wat === decoded.toText({ foldExprs: false, inlineExport: false }), engine.id);
      decoded.destroy();
      await pane.locator('.inspect-wasm').click();
      const dialog = page.locator('.wasm-info');
      assert.match(await dialog.textContent(), /memory[\s\S]*_start|_start[\s\S]*memory/);
      for (const { module: ns, name } of WebAssembly.Module.imports(module)) {
        assert.ok((await dialog.textContent()).includes(ns + '.' + name));
      }
      await dialog.getByRole('button', { name: 'Close' }).click();
    }
  });

  test('Input keeps keyboard focus and test values across row edits and mode changes', async (t) => {
    const page = await open(t);
    const toggle = page.getByRole('button', { name: 'Input', exact: true });
    const fields = page.getByRole('textbox', { name: 'Input', exact: true });
    const tests = page.getByRole('checkbox', { name: 'Test cases' });
    const remove = page.getByRole('button', { name: 'Remove case' });
    await toggle.press('Enter');
    assert.ok(await fields.evaluate((el) => el === document.activeElement));
    await fields.fill('one');
    await tests.check();
    for (const value of ['two', 'three']) {
      await page.getByRole('button', { name: 'Add case' }).press('Enter');
      assert.ok(await fields.last().evaluate((el) => el === document.activeElement));
      await fields.last().fill(value);
    }
    await tests.uncheck();
    assert.equal(await fields.inputValue(), 'one');
    await tests.check();
    await remove.nth(1).press('Enter');
    assert.equal(await page.inputValue('#inputs textarea:focus'), 'three');
    await remove.last().press('Enter');
    assert.equal(await page.inputValue('#inputs textarea:focus'), 'one');
    assert.equal(await remove.count(), 0);
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  });

  test('Input edits do not change queued test cases', { skip: !nim }, async (t) => {
    const page = await open(t, '#v=' + nim.id, { memory: 2 });
    await setSource(page, 'stdout.write stdin.readAll()');
    await page.click('.duplicate');
    await page.click('#input');
    await page.check('#test-mode');
    const fields = page.locator('#inputs textarea');
    await fields.first().fill('before');
    await fields.last().fill('before');
    const gate = Promise.withResolvers();
    await page.route(/nim\.wasm\?/, async (route) => {
      await gate.promise;
      await route.continue();
    });
    try {
      await page.click('#run');
      await page.locator('.state').last().filter({ hasText: 'Queued' }).waitFor();
      await fields.first().fill('after');
      await fields.last().fill('after');
    } finally {
      gate.resolve();
    }
    for (const pane of await page.locator('article').all())
      await pane.locator('.case-results .pass').waitFor();
    assert.deepEqual(await page.locator('.case-results tbody td:first-child').allTextContents(), [
      'before',
      'before',
    ]);
  });

  test('Input runs each case in a fresh instance of one Nim build', { skip: !nim }, async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await setSource(page, 'stdout.write stdin.readAll()');
    await page.click('#input');
    const inputs = page.locator('#inputs textarea[aria-label="Input"]');
    await inputs.first().fill('héllo\n星');
    await run(page);
    assert.equal(await page.textContent('.output'), 'héllo\n星');
    assert.match(await page.textContent('.wasm-bar span'), /Compile \d.*Run \d/);

    await setSource(
      page,
      `static: echo "built"
let line = stdin.readLine()
echo line
if line == "stop": quit(17)`,
    );
    await page.check('#test-mode');
    const rows = [
      ['héllo', 'héllo'],
      ['stop', 'stop'],
      ['3', '4'],
    ];
    for (const [i, [input, expected]] of rows.entries()) {
      if (i) await page.click('#add-case');
      await inputs.nth(i).fill(input);
      await page.locator('#inputs textarea[aria-label="Expected output"]').nth(i).fill(expected);
    }
    await run(page, 17);
    assert.equal(await page.textContent('.stderr'), 'built\n');
    const results = page.locator('.case-results tbody tr');
    assert.deepEqual(await results.locator('td:nth-child(3)').allTextContents(), [
      'héllo\n',
      'stop\n',
      '3\n',
    ]);
    assert.deepEqual(await results.locator('td:last-child').allTextContents(), ['Pass', 'Exit 17', 'Fail']);
    await inputs.first().fill('changed');
    await page.locator('.state').filter({ hasText: 'Outdated' }).waitFor();
    await page.selectOption('.format', 'c');
    await page.waitForSelector('.wasm-bar, .case-results', { state: 'detached' });
  });

  test('Input validation rejects invalid share data before use', async (t) => {
    const page = await open(t);
    const valid = await page.evaluate(async () => {
      const { validateInputs } = await import(window.workspace);
      const plain = { input: 'a' },
        test = { input: 'x', expected: '' };
      return [
        [],
        [plain],
        [test, test],
        null,
        [null],
        [plain, test],
        [{ input: 5 }],
        [{ input: 'x', expected: false }],
        [{ input: 'x'.repeat(16385) }],
        Array(17).fill(test),
      ].map((cases) => {
        try {
          validateInputs(cases);
          return true;
        } catch {
          return false;
        }
      });
    });
    assert.deepEqual(valid, [true, true, true, false, false, false, false, false, false, false]);
  });

  test('Share restores test cases without running them', async (t) => {
    const page = await open(t);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await page.click('#input');
    await page.check('#test-mode');
    await page.fill('#inputs textarea[aria-label="Input"]', 'a\nβ');
    await page.click('#add-case');
    await page.locator('#inputs textarea').last().fill('42');
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const restored = await open(t, new URL(link).hash);
    await restored.click('#input');
    assert.ok(await restored.isChecked('#test-mode'));
    assert.deepEqual(
      await restored.locator('#inputs textarea').evaluateAll((nodes) => nodes.map((n) => n.value)),
      ['a\nβ', '', '', '42'],
    );
    assert.equal(await restored.locator('.wasm-bar').count(), 0);
    await restored.locator('#inputs button').first().click();
    assert.equal(await restored.locator('#inputs textarea').count(), 2);
  });

  test(
    'Nimony Check stops after semantic analysis and Run flags ignored input',
    { skip: !nimony },
    async (t) => {
      const page = await open(t, '#v=' + nimony.id);
      const results = await page.evaluate(async () => {
        const { catalog } = await import(window.workspace);
        const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nimony');
        const stages = new Set();
        compiler.update = () => stages.add(compiler.stage);
        const checked = await compiler.start('import std/syncio\necho 42', 'check');
        const bad = await compiler.start('let x = unknownName', 'check');
        const checkStages = [...stages];
        const ran = await compiler.start('import std/syncio\necho 42', 'run', '', {
          cases: [{ input: 'a' }],
        });
        return { checked, bad, checkStages, ran };
      });
      assert.equal(results.checked.code, 0);
      assert.equal(results.bad.code, 1);
      assert.ok(!results.checkStages.some((stage) => ['Running', 'Compiling'].includes(stage)));
      assert.ok(results.ran.compiled && results.ran.inputIgnored);
      assert.equal(results.ran.output, '42\n');
    },
  );

  test(
    'Input keeps test boundaries in Diff when concatenated stdout would match',
    { skip: !nim },
    async (t) => {
      const cases = [
        { input: 'a', expected: 'A' },
        { input: 'b', expected: 'B' },
      ];
      const page = await open(
        t,
        '#v=' + nim.id + '&i=' + Buffer.from(JSON.stringify(cases)).toString('base64url'),
      );
      await setSource(
        page,
        `let a = stdin.readLine() == "a"
when defined(other):
  if a: stdout.write "AB"
else:
  stdout.write(if a: "A" else: "B")`,
      );
      await page.click('.duplicate');
      await page.locator('.pane-flags').last().click();
      await page.fill('#compiler-flags', '-d:other');
      await page.click('#apply-flags');
      await run(page);
      await page.click('#diff');
      await page.locator('.result').last().locator('mark').first().waitFor();
      assert.match(await page.locator('.result').last().textContent(), /"AB"\nCase 2 .*""/);
    },
  );

  test(
    'missing expansion names do not trigger downloads or installation errors',
    { skip: !nim },
    async (t) => {
      const page = await open(t, '#v=' + nim.id + '&f=arc');
      await page.click('#run');
      assert.match(await page.locator('.target').evaluate((el) => el.validationMessage), /procedure name/);
      await page.click('#manage');
      assert.equal(await page.locator('#inventory .entry button').first().textContent(), 'Download');
    },
  );
};
