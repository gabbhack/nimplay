module.exports = ({ test, assert, open, run, setSource, source, nim }) => {
  const pins = { greeting: 'a'.repeat(40), common: 'b'.repeat(40) };
  const previous = 'c'.repeat(40);
  const registry = 'https://raw.githubusercontent.com/nim-lang/packages/master/packages.json';
  const tree = (name, sha) => `https://api.github.com/repos/example/${name}/git/trees/${sha}?recursive=1`;
  const headers = { 'access-control-allow-origin': '*' };
  const row = (page, name) => page.locator('#package-list .entry').filter({ has: page.getByText(name, { exact: true }) });
  const select = (page, locks = pins) => page.evaluate(async locks =>
    (await import('./assets/package-manager.js?v=9')).selectPackages(['greeting'], locks), locks);
  const state = page => page.evaluate(async () => {
    const { packageLocks, packageNames, packageSnapshot } = await import('./assets/package-manager.js?v=9');
    return { locks: packageLocks(), names: packageNames(), mounted: packageSnapshot().map(pkg => pkg.name) };
  });

  async function repositories(page) {
    const requests = [];
    const files = new Map([[registry, JSON.stringify(Object.keys(pins).map(name =>
      ({ name, method: 'git', url: `https://github.com/example/${name}` })))]]);
    for (const [name, revision] of Object.entries(pins)) {
      for (const ref of ['HEAD', revision]) {
        const sha = ref === 'HEAD' ? previous : revision;
        const sources = name === 'greeting' ? {
          'greeting.nimble': 'requires "common"',
          'greeting.nim': 'import pkg/common\nexport common',
        } : { 'common.nim': `const word* = "${sha}"` };
        const entries = Object.entries(sources).map(([path, body]) => {
          files.set(`https://raw.githubusercontent.com/example/${name}/${sha}/${path}`, body);
          return { path, size: body.length, type: 'blob' };
        });
        files.set(tree(name, ref), JSON.stringify({ sha, tree: entries }));
      }
    }
    await page.route(/^https:\/\//, route => {
      const url = route.request().url();
      requests.push(url);
      return route.fulfill({ status: files.has(url) ? 200 : 404, headers, body: files.get(url) || '' });
    });
    return requests;
  }

  test('Locks: restore direct and transitive trees offline and download both only on demand', { skip: !nim }, async t => {
    const page = await open(t, '#v=' + nim.id);
    const requests = await repositories(page);
    assert.equal(await select(page), 1);
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
    await setSource(page, 'import greeting\necho word');
    await run(page, 1);
    assert.deepEqual(requests, []);
    await page.click('#packages');
    const greeting = row(page, 'greeting');
    await greeting.getByText('Download').waitFor();
    assert.deepEqual(requests, [registry]);
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    assert.deepEqual(requests.filter(url => url.includes('/git/trees/')), [tree('greeting', pins.greeting), tree('common', pins.common)]);
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: ['greeting', 'common'] });
    await page.click('#close-packages');
    await run(page);
    assert.equal(await page.textContent('.output'), pins.common + '\n');
  });

  test('Locks: Directory tags and commits travel with their resolved trees to a fresh device', async t => {
    const page = await open(t);
    const requests = await repositories(page);
    const refs = { greeting: 'v1.2.3', common: 'd'.repeat(40) };
    const names = Object.entries(refs).map(([name, ref]) => name + '@' + ref);
    // The dependency commit and tag resolve to tree IDs distinct from both refs.
    for (const [name, ref] of Object.entries(refs)) {
      await page.route(tree(name, ref), route => route.fallback({ url: tree(name, pins[name]) }));
    }
    await page.goto(page.url() + '#b=&p=' + names.join(','));
    await page.getByText('2 missing', { exact: true }).waitFor();
    async function share() {
      await page.evaluate(() => {
        window.shared = null;
        navigator.clipboard.writeText = async url => { window.shared = url; };
      });
      await page.click('#share');
      return (await page.waitForFunction(() => window.shared)).jsonValue();
    }
    const before = new URLSearchParams(new URL(await share()).hash.slice(1));
    assert.equal(before.get('p'), names.join(','));
    assert.equal(before.has('r'), false);
    assert.deepEqual(requests, []);
    async function install(target) {
      await target.click('#packages');
      const greeting = row(target, names[0]);
      await greeting.getByText('Download').click();
      await greeting.getByText('Remove').waitFor();
      await target.click('#close-packages');
      assert.deepEqual(await state(target), { locks: pins, names, mounted: ['greeting', 'common'] });
    }
    await install(page);
    const other = await open(t);
    const reads = await repositories(other);
    await other.goto(await share());
    await other.getByText('2 missing', { exact: true }).waitFor();
    assert.deepEqual(await state(other), { locks: pins, names, mounted: [] });
    assert.deepEqual(reads, []);
    await install(other);
    assert.deepEqual(reads.filter(url => url.includes('/git/trees/')), [tree('greeting', pins.greeting), tree('common', pins.common)]);
  });

  test('Locks: adding packages preserves the limit for unresolved pins', async t => {
    const locks = Object.fromEntries(Array.from({ length: 128 }, (_, i) => ['absent' + i, previous]));
    const page = await open(t, '#b=&p=absent0&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'));
    await repositories(page);
    await page.click('#packages');
    await row(page, 'common').getByText('Download').click();
    await page.locator('#package-status.failed').filter({ hasText: 'Package limit' }).waitFor();
    assert.deepEqual(await state(page), { locks, names: ['absent0'], mounted: [] });
  });

  test('Locks: extra cached sources on another device cannot make a draft unreadable', async t => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    const common = row(page, 'common');
    await common.getByText('Download').click();
    await common.getByText('Remove').waitFor();
    await page.click('#close-packages');

    // The sender pinned one complete 128-package graph but had no copy of common.
    const locks = Object.fromEntries(Array.from({ length: 128 }, (_, i) => ['absent' + i, previous]));
    await page.goto(page.url() + '#b=&p=absent0,common&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'));
    await page.locator('#packages span').filter({ hasText: 'Over limit' }).waitFor();
    assert.deepEqual(await state(page), { locks, names: ['absent0', 'common'], mounted: [] });
    await setSource(page, 'echo 3');
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.equal(await source(page), 'echo 3');
    assert.deepEqual((await state(page)).locks, locks);
    await page.click('#packages');
    await page.locator('#package-status').filter({ hasText: 'More than 128' }).waitFor();
    await row(page, 'absent0').getByText('Omit').click();
    assert.deepEqual(await state(page), { locks: { common: previous }, names: ['common'], mounted: ['common'] });
  });

  test('Locks: mismatched revisions require explicit replacement, including an installed dependency', async t => {
    const page = await open(t);
    const requests = await repositories(page);
    await page.click('#packages');
    const greeting = row(page, 'greeting'), common = row(page, 'common');
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    assert.deepEqual((await state(page)).locks, { greeting: previous, common: previous });
    requests.length = 0;
    assert.equal(await select(page), 2);
    assert.equal(await page.textContent('#packages span'), '2 mismatches');
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
    await page.click('#packages');
    assert.match(await greeting.textContent(), /Revision mismatch.*ccccccc.*aaaaaaa/);
    assert.deepEqual(requests, []);
    await greeting.getByText('Replace').click();
    await greeting.getByText('Remove').waitFor();
    assert.match(await common.textContent(), /Revision mismatch.*ccccccc.*bbbbbbb/);
    assert.deepEqual((await state(page)).mounted, ['greeting']);
    assert.ok(!requests.some(url => url.includes('/common/')));
    await common.getByText('Replace').click();
    await common.getByText('Required', { exact: true }).waitFor();
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: ['greeting', 'common'] });
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: ['greeting', 'common'] });
    await page.click('#packages');
    await greeting.getByText('Remove').click();
    await common.getByText('Download').waitFor();
    assert.deepEqual((await state(page)).locks, {});
  });

  test('Locks: replacement respects removal by another tab while downloading', async t => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    const greeting = row(page, 'greeting');
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    await select(page);
    const other = await page.context().newPage();
    await repositories(other);
    await other.goto(page.url() + '#p=greeting');
    await other.click('#packages');
    await page.route(tree('greeting', pins.greeting), async route => {
      await row(other, 'greeting').getByText('Remove').click();
      await row(other, 'greeting').getByText('Download').waitFor();
      await route.fallback();
    });
    await page.click('#packages');
    await greeting.getByText('Replace').click();
    await page.locator('#package-status.failed').filter({ hasText: 'changed in another tab' }).waitFor();
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
    assert.equal(await page.textContent('#packages span'), '1 missing');
  });

  test('Locks: pin jsDelivr sources and manifest, reject drift before fetching files', async t => {
    const page = await open(t);
    const requests = await repositories(page);
    const listing = 'https://data.jsdelivr.com/v1/packages/gh/example/greeting@HEAD?structure=flat';
    const base = 'https://cdn.jsdelivr.net/gh/example/greeting@HEAD/';
    const hash = (text, format = 'base64') => require('node:crypto').createHash('sha256').update(text).digest(format);
    const manifest = 'requires "nim >= 1.6"', source = 'const word* = "hello"';
    const files = [];
    for (const [name, body] of [['greeting.nimble', manifest], ['greeting.nim', source]]) {
      files.push({ name: '/' + name, size: body.length, hash: hash(body) });
      await page.route(base + name, route => {
        requests.push(base + name);
        return route.fulfill({ headers, body });
      });
    }
    await page.route(tree('greeting', 'HEAD'), route => route.fulfill({ status: 403, headers }), { times: 1 });
    await page.route(listing, route => {
      requests.push(listing);
      return route.fulfill({ headers, json: { files } });
    });
    await page.click('#packages');
    const greeting = row(page, 'greeting'), download = greeting.getByText('Download');
    await download.click();
    await greeting.getByText('Remove').waitFor();
    const locks = (await state(page)).locks;
    const sorted = [['greeting.nim', hash(source)], ['greeting.nimble', hash(manifest)]];
    assert.equal(locks.greeting, 'cdn-' + hash(JSON.stringify(sorted), 'hex'));
    await greeting.getByText('Remove').click();
    await download.waitFor();
    requests.length = 0;
    await select(page, locks);
    await page.click('#packages');
    assert.match(await greeting.textContent(), /Pinned jsDelivr/);
    assert.deepEqual(requests, []);
    files[0].hash = hash('changed manifest');
    await download.click();
    await page.locator('#package-status.failed').filter({ hasText: 'jsDelivr listing changed' }).waitFor();
    assert.deepEqual(requests, [listing]);
    files[0].hash = hash(manifest);
    files.reverse();
    files.push({ name: '/README.md', hash: hash('new documentation') });
    files.push({ name: '/font.ttf', hash: hash('not previously pinned'), size: 21 });
    await download.click();
    await greeting.getByText('Remove').waitFor();
    assert.deepEqual(requests, [listing, listing, base + 'greeting.nimble', base + 'greeting.nim']);
    assert.deepEqual(await state(page), { locks, names: ['greeting'], mounted: ['greeting'] });
  });

  test('Locks: reject malformed pins, wrong Git trees and unpinned fallbacks', async t => {
    const page = await open(t);
    const requests = await repositories(page);
    await select(page);
    for (const bad of [null, [], { '../bad': previous }, { greeting: 'HEAD' }, { greeting: [previous] }, { greeting: 'cdn-' + previous },
      Object.fromEntries(Array.from({ length: 129 }, (_, i) => ['lib' + i, previous]))]) {
      await assert.rejects(page.evaluate(async locks =>
        (await import('./assets/package-manager.js?v=9')).validateLocks(locks), bad), /Invalid package revisions/);
    }
    await page.click('#packages');
    const url = tree('greeting', pins.greeting);
    const download = row(page, 'greeting').getByText('Download');
    await page.route(url, route => route.fulfill({ headers, json: { sha: previous, tree: [] } }), { times: 1 });
    await download.click();
    await page.locator('#package-status.failed').filter({ hasText: 'different revision' }).waitFor();
    await page.route(url, route => route.fulfill({ status: 403, headers }), { times: 1 });
    await download.click();
    await page.locator('#package-status.failed').filter({ hasText: 'HTTP 403' }).waitFor();
    assert.deepEqual(requests, [registry, `https://data.jsdelivr.com/v1/packages/gh/example/greeting@${pins.greeting}?structure=flat`]);
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
  });
};
