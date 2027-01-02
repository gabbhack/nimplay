module.exports = ({ test, assert, open, source, setSource, addFile, fileTab, packages }) => {
  const versions = packages.filter((c) => c.engine === 'Nim');
  const checks = versions.filter((c) => c.formats.includes('check'));
  const rows = '#regression-dialog tbody tr';

  async function selectRange(page, range, compare = 'check') {
    await page.click('#regression');
    await page.selectOption('#regression-compare', compare);
    await page.selectOption('#regression-from', range[0].id);
    await page.selectOption('#regression-to', range.at(-1).id);
  }

  async function scan(page) {
    await page.click('#regression-start');
    await page.waitForSelector('#regression-compare:enabled', { timeout: 60000 });
    return page.textContent('#regression-status');
  }

  async function report(page) {
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (text) => {
        window.copied = text;
      };
    });
    await page.click('#regression-copy');
    await page.waitForFunction(() => window.copied);
    const text = await page.evaluate(() => window.copied);
    const url = new URL(text.match(/\[Open in NimPlay\]\(<(.+)>\)/)[1]);
    return { text, url };
  }

  test(
    'Find regression: a linear scan finds a change that recovers and copies the original project',
    { skip: checks.length < 3 },
    async (t) => {
      const range = checks.slice(0, 3).reverse();
      const page = await open(t, '#v=' + range[0].id + '&flags=-d:global');
      const code = `# \`\`\`
import helper
when not defined(global) or not defined(local) or answer != 42: {.error: "missing snapshot".}
when NimVersion == "${range[1].id}": {.error: "temporary failure".}`;
      await setSource(page, code);
      await addFile(page, 'helper', 'const answer* = 42');
      await fileTab(page, 'main.nim').click();
      await page.click('.pane-flags');
      await page.fill('#compiler-flags', '-d:local');
      await page.click('#apply-flags');
      await selectRange(page, range);
      await page.selectOption('#regression-to', range[0].id);
      assert.ok(await page.isDisabled('#regression-start'));
      await page.selectOption('#regression-to', range.at(-1).id);
      const size = range
        .flatMap((c) => Object.entries(c.files))
        .reduce((n, [name, f]) => n + (f.folder || name === 'stdlib.json' ? 0 : f.size), 0);
      assert.ok((await page.textContent('#regression-size')).includes((size / 1e6).toFixed(1) + ' MB'));
      await page.click('#regression-start');
      await setSource(page, 'echo "later edit"');
      await page.waitForSelector('#regression-compare:enabled', { timeout: 60000 });
      assert.ok(
        (await page.textContent('#regression-status')).includes('First change in Nim ' + range[1].id),
      );
      assert.deepEqual(await page.locator(rows + ' td:nth-child(2)').allTextContents(), [
        'Baseline',
        'Changed',
        'Same',
      ]);
      assert.match(await page.textContent('#regression-size'), /0\.0 MB/);
      const { text, url } = await report(page);
      assert.ok(text.includes('````nim\n' + code));
      assert.match(text, /helper\.nim[\s\S]*const answer\* = 42/);
      assert.match(text, /-d:global -d:local/);
      assert.match(text, /Compilation failed.*temporary failure/);
      for (const { id } of range) assert.ok(text.includes('Nim ' + id));
      await page.setViewportSize({ width: 320, height: 480 });
      assert.ok(await page.locator('.regression-body').evaluate((el) => el.scrollWidth <= el.clientWidth));
      await page.keyboard.press('Escape');
      await page.click('nav [data-view=results]');
      await page.click('#regression');
      assert.equal(await page.locator(rows).count(), 0);
      assert.ok(await page.isDisabled('#regression-copy'));
      const other = await open(t, url.hash);
      assert.equal(await source(other), code);
      assert.deepEqual(
        await other.locator('.compiler').evaluateAll((all) => all.map((c) => c.value)),
        range.map((c) => c.id),
      );
      assert.deepEqual(await other.locator('.format').evaluateAll((all) => all.map((c) => c.value)), [
        'check',
        'check',
        'check',
      ]);
    },
  );

  test(
    'Find regression: binary search checks the boundary, warns about reversals and reports skipped versions',
    { skip: checks.length < 4 },
    async (t) => {
      const devel = checks.find((pkg) => pkg.id === 'devel');
      const range = checks
        .filter((pkg) => pkg !== devel)
        .slice(0, devel ? 6 : 7)
        .reverse();
      if (devel) range.push(devel);
      const page = await open(t);
      await setSource(page, `when NimVersion != "${range[0].id}": {.error: "changed".}`);
      await selectRange(page, range);
      await page.selectOption('#regression-mode', 'binary');
      assert.match(await page.textContent('#regression-help'), /monotone.*miss/);
      assert.ok((await scan(page)).includes('First change in Nim ' + range[1].id));
      const checked = await page.locator(rows + ' td:first-child').allTextContents();
      assert.ok(checked.length < range.length);
      assert.deepEqual(checked.slice(0, 2), [range[0].id, range[1].id]);
      assert.equal(checked.at(-1), range.at(-1).id);
      const { text, url } = await report(page);
      for (const id of checked) assert.ok(text.includes('Nim ' + id));
      if (range.length > 6) {
        const params = new URLSearchParams(url.hash.slice(1));
        assert.equal(params.get('v'), checked.slice(0, 2).join(','));
        assert.ok(!params.has('o'), 'Stable releases must not inherit the devel revision');
      }
      await setSource(page, `when NimVersion == "${range[1].id}": {.error: "temporary".}`);
      assert.match(await scan(page), /Endpoints match.*skipped/);
      assert.equal(await page.locator(rows).count(), 2);
    },
  );

  const stable = checks
    .filter((c) => !c.revision)
    .slice(0, 2)
    .reverse();
  test(
    'Find regression: full compilation catches link failures without executing the program',
    { skip: stable.length < 2 },
    async (t) => {
      const page = await open(t);
      await setSource(
        page,
        `when NimVersion == "${stable[1].id}":
  proc external(): cint {.importc: "external_value".}
  echo external()
else:
  import std/strutils
  echo "x".repeat(262145)
  quit(42)`,
      );
      await selectRange(page, stable);
      assert.match(await scan(page), /No change/);
      assert.deepEqual(await page.locator(rows + ' td:last-child').allTextContents(), ['Passed', 'Passed']);

      await page.selectOption('#regression-compare', 'wasm');
      await page.selectOption('#regression-mode', 'binary');
      const sdk = Object.values(stable[0].files).reduce((n, file) => n + (file.folder ? file.size : 0), 0);
      assert.ok(sdk && (await page.textContent('#regression-size')).includes((sdk / 1e6).toFixed(1) + ' MB'));
      assert.ok((await scan(page)).includes('First change in Nim ' + stable[1].id));
      assert.equal(
        await page
          .locator(rows + ' td:last-child')
          .first()
          .textContent(),
        'Built',
      );
      assert.match(
        await page.locator(rows).last().textContent(),
        /Compilation failed.*undefined symbol: external_value/,
      );
      const { text, url } = await report(page);
      assert.match(text, /\*\*Compilation\*\*/);
      const other = await open(t, url.hash);
      assert.deepEqual(await other.locator('.format').evaluateAll((all) => all.map((c) => c.value)), [
        'wasm',
        'wasm',
      ]);
    },
  );

  test(
    'Find regression: nonzero program exits and exact stdout use the same stdin',
    { skip: versions.length < 2 },
    async (t) => {
      const range = versions.slice(0, 2).reverse();
      const page = await open(t);
      await setSource(
        page,
        `let data = stdin.readAll()
when NimVersion == "${range[0].id}":
  stdout.write data
  quit(1)
else:
  echo data
  quit(17)`,
      );
      await page.click('#input');
      await page.locator('#inputs textarea').first().fill('hello');
      await selectRange(page, range, 'exit');
      assert.match(await scan(page), /First change/);
      assert.deepEqual(await page.locator(rows + ' td:last-child').allTextContents(), ['Exit 1', 'Exit 17']);
      await page.selectOption('#regression-compare', 'stdout');
      assert.match(await scan(page), /First change/);
      assert.deepEqual(await page.locator(rows + ' td:last-child').allTextContents(), [
        '"hello"',
        '"hello\\n"',
      ]);
    },
  );

  test(
    'Find regression: distinguish traps from exit 1 and compare malformed UTF-8 byte for byte',
    { skip: versions.length < 2 },
    async (t) => {
      const range = versions.slice(0, 2).reverse();
      const page = await open(t);
      await setSource(
        page,
        `when NimVersion == "${range[1].id}":
  proc stop() =
    {.emit: "__builtin_trap();".}
  stop()
else: quit 1`,
      );
      await selectRange(page, range, 'exit');
      assert.match(await scan(page), /First change/);
      assert.match(await page.locator(rows).last().textContent(), /Trap: unreachable/);
      await setSource(
        page,
        `when NimVersion == "${range[1].id}": stdout.write "\\xff"
else: stdout.write "\\xfe"`,
      );
      await page.selectOption('#regression-compare', 'stdout');
      assert.match(await scan(page), /First change/);
      assert.match(await page.locator(rows).first().textContent(), /xFE/);
      assert.match(await page.locator(rows).last().textContent(), /xFF/);
    },
  );

  test(
    'Find regression: Stop cancels a download and network failures and timeouts leave a scan incomplete',
    { skip: checks.length < 2 },
    async (t) => {
      const range = checks.slice(0, 2).reverse();
      const page = await open(t);
      await selectRange(page, range);
      const file = `**/${range[1].files['nim.wasm'].sha256}/nim.wasm`;
      let release,
        requests = 0;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      await page.route(file, async (route) => {
        if (++requests === 1) await gate;
        await route.fulfill({ status: 503 });
      });
      const downloading = page.waitForRequest(file);
      await page.click('#regression-start');
      try {
        await downloading;
        await page.getByRole('button', { name: 'Stop', exact: true }).click();
        assert.match(await page.textContent('#regression-status'), /Stopped.*1 of 2/);
      } finally {
        release();
      }
      assert.match(await scan(page), /Incomplete.*HTTP 503/);
      assert.equal(await page.locator(rows).count(), 1);
      await page.evaluate(() => {
        const timer = window.setTimeout;
        window.setTimeout = (fn, delay, ...args) => timer(fn, delay === 30000 ? 0 : delay, ...args);
      });
      assert.match(await scan(page), /Incomplete.*timed out/);
      assert.equal(await page.locator(rows).count(), 0);
    },
  );
};
