const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = ({ test, assert, open, packages, root, setSource }) => {
  const tips = packages.filter((pkg) => pkg.revision);
  const stable = packages.find((pkg) => pkg.engine === 'Nim' && !pkg.revision);
  const devel = tips.find((pkg) => pkg.id === 'devel');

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
        const pinned = readFileSync('tools/nim.sha256', 'utf8')
          .trim()
          .split('\n')
          .map((line) => line.split('-')[1]);
        const releases = packages.filter((pkg) => pkg.engine === 'Nim' && !pkg.revision);
        assert.deepEqual(releases.map((pkg) => pkg.id).sort(), pinned.sort());
        assert.ok(packages.every((pkg) => pkg.engine !== 'Nim' || pkg.linux));
        assert.ok(existsSync(join(root, 'compilers/nimpretty/manifest.json')));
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
          window.link = url;
        };
      });
      await page.click('#share');
      await page.waitForFunction(() => window.link);
      const url = new URL(await page.evaluate(() => window.link));
      const params = new URLSearchParams(url.hash.slice(1));
      const options = JSON.parse(Buffer.from(params.get('o'), 'base64url'));
      assert.deepEqual(
        options.map((o) => o.revision),
        tips.map((pkg) => pkg.revision),
      );
      options[0].revision = 'b'.repeat(40);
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
      const saved = new URLSearchParams(url.hash.slice(1)).get('o');
      assert.deepEqual(
        JSON.parse(Buffer.from(saved, 'base64url')).map((o) => o.revision),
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
