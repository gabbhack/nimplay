module.exports = ({ test, assert, open, run, source, setSource, packages, sharedProject }) => {
  const nim = packages.find((c) => c.id === '2.4.4');
  const nimony = packages.find((c) => c.id === 'nimony-0.6.5');

  test('examples: lesson notes render Markdown as text and safe elements', async (t) => {
    const page = await open(t);
    await page.evaluate(async () => {
      const { basics } = await import(window.workspace);
      basics[0].description = '**Read** `result`\n\n<img src=x onerror=alert(1)>';
    });
    await page.selectOption('#examples', 'squares');
    assert.ok(await page.isHidden('#lesson'));
    await page.click('#lesson-toggle');
    assert.equal(await page.textContent('#lesson p strong'), 'Read');
    assert.equal(await page.textContent('#lesson p code'), 'result');
    assert.match(await page.textContent('#lesson'), /<img src=x/);
    assert.equal(await page.locator('#lesson img').count(), 0);
    await page.selectOption('#examples', 'blank');
    assert.ok(await page.isHidden('#lesson-toggle'));
    assert.ok(await page.isHidden('#lesson'));
  });

  test(
    'examples: tutorials restore files and flags, respect cancellation and leave packages offline',
    { skip: !nim },
    async (t) => {
      const page = await open(t);
      const requests = [];
      await page.route(/^https:\/\//, (route) => {
        requests.push(route.request().url());
        return route.abort();
      });
      await page.selectOption('#examples', 'modules');
      assert.equal(await page.inputValue('#examples'), '');
      assert.equal(await page.inputValue('.compiler'), nim.id);
      assert.ok(await page.isVisible('#lesson'));
      assert.match(await page.textContent('#lesson'), /-d:pilot=Ada/);
      assert.deepEqual(await page.locator('#file-tabs button').allTextContents(), [
        'main.nim',
        'lib/greeter.nim',
        'lib/crew.nim',
      ]);
      await run(page);
      assert.equal(await page.textContent('.output'), 'Welcome aboard, Ada!\n');

      await page.locator('#file-tabs button').last().click();
      await setSource(page, '# keep my changes');
      page.once('dialog', (d) => d.dismiss());
      await page.selectOption('#examples', 'bit-mask');
      assert.equal(await source(page), '# keep my changes');
      assert.match(await page.textContent('#lesson-title'), /greeting/);
      page.once('dialog', (d) => d.accept());
      await page.selectOption('#examples', 'bit-mask');
      assert.deepEqual(await page.locator('#file-tabs button').allTextContents(), ['main.nim', 'masks.nim']);
      assert.equal(await page.textContent('#packages span'), '1 missing');
      assert.equal(await page.getAttribute('#flags', 'title'), 'Compiler flags');
      assert.deepEqual(requests, []);
      await page.setViewportSize({ width: 320, height: 568 });
      assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
      await page.click('#input');
      await page.check('#test-mode');
      await page.click('#add-case');
      assert.ok(await page.isVisible('#editor'));
      await page.click('#lesson-toggle');
      assert.ok(await page.isHidden('#lesson'));
    },
  );

  test(
    'examples: macro and ARC lessons generate reports for the named targets',
    { skip: !nim },
    async (t) => {
      const page = await open(t);
      for (const [format, target, report] of [
        ['macro', 'twice', /inc counter, 1\ninc counter, 1/],
        ['arc', 'showCopy', /--expandArc: showCopy[\s\S]*=copy[\s\S]*=destroy/],
      ]) {
        await page.selectOption('#examples', format);
        assert.equal(await page.inputValue('.format'), format);
        assert.equal(await page.inputValue('.target'), target);
        await run(page);
        assert.match(await page.textContent('.output'), report);
      }
    },
  );

  test('examples: Nimony package lesson waits for an explicit download', { skip: !nimony }, async (t) => {
    const page = await open(t);
    const requests = [];
    await page.route(/^https:\/\//, (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    await page.selectOption('#examples', 'range-value');
    assert.equal(await page.inputValue('.compiler'), nimony.id);
    assert.equal(await page.textContent('#packages span'), '1 missing');
    assert.match(await page.textContent('#lesson'), /nimvcl/);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const shared = await sharedProject(await page.evaluate(() => navigator.clipboard.readText()));
    assert.match(shared.locks.nimvcl, /^[a-f0-9]{40}$/);
    assert.match(shared.locks.sdl3, /^[a-f0-9]{40}$/);
    assert.deepEqual(shared.packages, ['nimvcl@' + shared.locks.nimvcl]);
    await run(page, 1);
    assert.match(await page.textContent('.output'), /cannot open file.*rangevalue/);
    assert.deepEqual(requests, []);
  });

  test('examples: runnable lessons match their expected output', { skip: !nim && !nimony }, async (t) => {
    const page = await open(t);
    const lessons = nim ? ['generics', 'tiles', 'wasm-layout'] : [];
    if (nimony) lessons.push('shapes');
    for (const id of lessons) {
      await page.selectOption('#examples', id);
      await run(page);
      assert.equal(await page.textContent('.output'), (await page.textContent('#lesson pre')) + '\n', id);
    }
  });

  test('examples: Nim vs Nimony runs both sides of each comparison', { skip: !nim || !nimony }, async (t) => {
    const page = await open(t, '#v=' + nim.id);
    for (const [id, outputs] of [
      ['vs-echo', ['echo is in scope\n', 'echo comes from std/syncio\n']],
      ['vs-errors', ['not a digit\n', 'ValueError\n']],
      ['vs-overflow', ['OverflowDefect\n', 'wrapped to -2147483648\n']],
    ]) {
      await page.selectOption('#examples', id);
      await run(page);
      assert.deepEqual(await page.locator('.output').allTextContents(), outputs, id);
    }
  });
};
