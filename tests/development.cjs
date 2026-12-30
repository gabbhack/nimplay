module.exports = ({ sharedProject, test, assert, open, packages, run, setSource }) => {
  const tips = packages.filter((pkg) => pkg.revision);
  const stable = packages.find((pkg) => pkg.engine === 'Nim' && !pkg.revision);
  const devel = tips.find((pkg) => pkg.id === 'devel');

  const nimonyIds = ['nimony-6.0.0', 'nimony-0.6.5', 'nimony-head'];
  const hasAll = nimonyIds.every((id) => packages.some((pkg) => pkg.id === id));
  test(
    'Nimony: released versions and HEAD run array membership without host plugins',
    { skip: !hasAll && !process.env.GITHUB_ACTIONS },
    async (t) => {
      assert.ok(hasAll, 'Expected Nimony 6.0.0, 0.6.5 and HEAD in the catalog');
      const page = await open(t, '#v=' + nimonyIds.join(','));
      assert.deepEqual(
        await page.locator('.compiler').evaluateAll((all) => all.map((c) => c.value)),
        nimonyIds,
      );
      await setSource(page, 'import std/syncio\necho 2 in [1, 2, 3]');
      await run(page);
      assert.deepEqual(
        await page.locator('.output').allTextContents(),
        nimonyIds.map(() => 'true\n'),
      );
    },
  );

  test(
    'Development compilers: separate identities, pinned links and visible revision changes',
    { skip: !tips.length && !process.env.GITHUB_ACTIONS },
    async (t) => {
      if (process.env.GITHUB_ACTIONS) {
        assert.deepEqual(
          tips.map((pkg) => pkg.id),
          ['devel', 'nimony-head'],
        );
        assert.ok(packages.some((pkg) => pkg.engine === 'Nimony' && !pkg.revision));
        assert.ok(stable);
      }
      const page = await open(t);
      const selection = () => page.locator('.compiler').evaluateAll((all) => all.map((c) => c.value));
      assert.deepEqual(
        await selection(),
        [...new Set(packages.map((p) => p.engine))].map(
          (engine) => packages.find((pkg) => pkg.engine === engine).id,
        ),
      );
      const ids = tips.map((pkg) => pkg.id);
      for (const pkg of tips) {
        assert.match(pkg.revision, /^[a-f0-9]{40}$/);
        assert.equal(
          await page
            .locator('article')
            .first()
            .locator(`optgroup[label=Development] option[value="${pkg.id}"]`)
            .count(),
          1,
        );
      }
      await page.goto(page.url() + '#v=' + ids.join(','));
      await page.waitForSelector('article .build:not([hidden])');
      assert.deepEqual(await selection(), ids);
      for (const [index, pkg] of tips.entries()) {
        const name = pkg.engine === 'Nim' ? 'Nim devel' : 'Nimony HEAD';
        const badge = page.locator('.build').nth(index);
        assert.equal(await badge.textContent(), `${name} · ${pkg.version} · ${pkg.revision.slice(0, 7)}`);
        assert.equal(
          await badge.getAttribute('href'),
          `https://github.com/nim-lang/${pkg.engine}/commit/${pkg.revision}`,
        );
      }
      await page.evaluate(() => {
        navigator.clipboard.writeText = async (url) => {
          window.copiedURL = url;
        };
      });
      await page.click('#share');
      await page.waitForFunction(() => window.copiedURL);
      const url = new URL(await page.evaluate(() => window.copiedURL));
      const { selected } = await sharedProject(url);
      assert.deepEqual(
        selected.map((p) => p.id),
        ids,
      );
      const options = selected.map(({ revision }) => ({ revision }));
      assert.deepEqual(
        options.map((o) => o.revision),
        tips.map((pkg) => pkg.revision),
      );
      options[0].revision = 'b'.repeat(40);
      const params = new URLSearchParams({ v: ids.join(',') });
      params.set('o', Buffer.from(JSON.stringify(options)).toString('base64url'));
      const other = await open(t, '#' + params);
      assert.match(await other.locator('.build').first().textContent(), /Saved with bbbbbbb/);
      assert.ok(
        await other.evaluate(
          () => !performance.getEntriesByType('resource').some((r) => r.name.includes('.wasm')),
        ),
      );
    },
  );

  test(
    'Development compilers: duplicate, drafts and Share retain the requested revision',
    { skip: !devel },
    async (t) => {
      const revision = 'a'.repeat(40);
      const options = Buffer.from(JSON.stringify([{ revision }])).toString('base64url');
      const page = await open(t, `#v=devel&o=${options}`);
      await page.click('.duplicate');
      const badges = page.locator('.build').filter({ hasText: 'Saved with aaaaaaa' });
      assert.equal(await badges.count(), 2);
      await setSource(page, 'echo 22');
      await page.click('#projects');
      await page.reload();
      await page.waitForSelector('#run:enabled');
      assert.equal(await badges.count(), 2);
      await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
      await page.click('#share');
      await page.getByText('Link copied', { exact: true }).waitFor();
      const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
      const { selected } = await sharedProject(url);
      assert.deepEqual(
        selected.map((o) => o.revision),
        [revision, revision],
      );
    },
  );

  test(
    'Development compilers: scan Nim devel after the newest stable release and record the commit',
    { skip: !devel || !stable },
    async (t) => {
      const page = await open(t, '#v=' + stable.id);
      await setSource(page, 'echo NimVersion');
      await page.click('#regression');
      await page.selectOption('#regression-from', stable.id);
      assert.equal(await page.inputValue('#regression-to'), devel.id);
      await page.click('#regression-start');
      await page.waitForSelector('#regression-copy:enabled', { timeout: 60000 });
      assert.deepEqual(await page.locator('#regression-dialog tbody td:first-child').allTextContents(), [
        stable.id,
        devel.id,
      ]);
      await page.evaluate(() => {
        navigator.clipboard.writeText = async (text) => {
          window.issue = text;
        };
      });
      await page.click('#regression-copy');
      await page.waitForFunction(() => window.issue);
      assert.ok((await page.evaluate(() => window.issue)).includes(devel.revision));
    },
  );
};
