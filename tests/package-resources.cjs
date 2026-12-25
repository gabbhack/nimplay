module.exports = ({ test, assert, open, run, setSource, packages }) => {
  const crypto = require('node:crypto');
  const hash = data => crypto.createHash('sha256').update(data).digest('base64');
  const sha = '1'.repeat(40);
  const repo = 'example/kit';
  const registry = 'https://raw.githubusercontent.com/nim-lang/packages/master/packages.json';
  const api = (name, ref = 'HEAD') => `https://api.github.com/repos/${name}/git/trees/${ref}?recursive=1`;
  const listing = ref => `https://data.jsdelivr.com/v1/packages/gh/${repo}@${ref}?structure=flat`;
  const raw = (ref, path) => `https://raw.githubusercontent.com/${repo}/${ref}/${path}`;
  const headers = { 'access-control-allow-origin': '*' };
  const index = ['kit', 'helper'].map(name => ({ name, method: 'git', url: `https://github.com/example/${name}` }));
  const snapshot = page => page.evaluate(async () => {
    const { packageLocks, packageSnapshot } = await import('./assets/package-manager.js?v=10');
    return { locks: packageLocks(), names: packageSnapshot().map(pkg => pkg.name) };
  });

  async function setup(t, fragment, responses) {
    const page = await open(t, fragment);
    const requests = [];
    responses.set(registry, { json: index });
    await page.route(/^https:\/\//, route => {
      const url = route.request().url();
      requests.push(url);
      return route.fulfill({ headers, ...responses.get(url) || { status: 404 } });
    });
    await page.click('#packages');
    const row = page.locator('#package-list .entry').filter({ hasText: 'example/kit' });
    const download = () => row.getByText('Download', { exact: true }).click();
    const remove = row.getByText('Remove', { exact: true });
    const error = hasText => page.locator('#package-status.failed').filter({ hasText }).waitFor();
    return { page, requests, download, remove, error };
  }

  function github(responses, name, files, ref = 'HEAD') {
    const tree = Object.entries(files).map(([path, body]) => {
      responses.set(`https://raw.githubusercontent.com/${name}/${sha}/${path}`, { body });
      return { type: 'blob', path, size: Buffer.byteLength(body) };
    });
    responses.set(api(name, ref), { json: { tree, sha } });
    return tree;
  }

  test('Packages: binary staticRead, C headers on both targets and only selected Linux .compile units',
    { skip: !packages.some(p => p.linux && p.id === '2.4.4') }, async t => {
      const responses = new Map();
      const folder = 'native/' + 'nested/'.repeat(13);
      const tree = github(responses, repo, {
        'kit.nimble': `srcDir = "src"
installExt = @["nim", "h", "c", "icon", "nims",]
requires "https://github.com/example/helper.git >= 1.0"`,
        'src/kit.nim': `import std/os, helper
const icon = staticRead("fonts/tool.icon")
const header = currentSourcePath.parentDir / "${folder}kit.h"
proc inlineAnswer(): cint {.importc, header: header.}
when defined(arm64):
  {.compile: "${folder}kit.c".}
  proc fromC(): cint {.importc.}
proc show*() =
  echo icon.len, " ", ord(icon[1]), " ", ord(icon[2]), " ", inlineAnswer(), " ", label
  when defined(arm64): echo fromC()`,
        'src/fonts/tool.icon': Buffer.from([1, 0, 255]),
        [`src/${folder}kit.h`]: 'static int inlineAnswer(void) { return 42; }',
        [`src/${folder}kit.c`]: '#include "kit.h"\nint fromC(void) { return inlineAnswer()+1; }',
        'src/win32.c': '#error not the current platform',
        'src/kit.nims': 'quit 1',
        'src/ignore.txt': 'not in installExt',
        'src/../other.icon': 'invalid',
        'outside.icon': 'outside srcDir',
      });
      tree.push({ type: 'blob', path: 'src/unsafe.h', mode: '120000', size: 3 });
      github(responses, 'example/helper', { 'helper.nim': 'const label* = "OK"' });
      const { page, requests, download, remove } = await setup(t, '#v=2.4.4', responses);
      await download();
      await remove.waitFor();
      assert.deepEqual((await snapshot(page)).names, ['kit', 'helper']);
      assert.ok(!requests.some(url => /unsafe|outside|ignore|\.nims|other\.icon/.test(url)));
      await page.click('#close-packages');
      await page.reload();
      await page.waitForSelector('#run:enabled');
      await setSource(page, 'import kit\nshow()');
      page.setDefaultTimeout(35000);
      for (const [target, output] of [['wasi', ''], ['linux', '43\n']]) {
        await page.selectOption('.runtime', target);
        await run(page);
        assert.equal(await page.textContent('.output'), '3 0 255 42 OK\n' + output);
      }
    });

  test('Packages: non-registry repositories require approval and cannot substitute registered dependencies', async t => {
    const responses = new Map();
    const kit = url => github(responses, repo, { 'kit.nimble': `requires "${url}"`, 'kit.nim': 'discard' });
    kit('https://github.com/other/helper');
    const { page, requests, download, error, remove } = await setup(t, '', responses);
    await download();
    await error('conflicts with registered package');
    kit('https://example.net/other/kit');
    await download();
    await error('Unsupported Nimble requirement');
    kit('https://github.com/other/util');
    github(responses, 'other/util', { 'util.nim': 'discard' });
    for (const accept of [false, true]) {
      page.once('dialog', async d => {
        assert.match(d.message(), /other\/util/);
        await (accept ? d.accept() : d.dismiss());
      });
      await download();
      if (!accept) {
        await error('not approved');
        assert.ok(!requests.some(url => url.includes('/other/')));
        assert.deepEqual((await snapshot(page)).names, []);
      }
    }
    await remove.waitFor();
    assert.deepEqual((await snapshot(page)).names, ['kit', 'util']);
    await remove.click();
    await page.locator('#package-status').filter({ hasText: '0 installed' }).waitFor();
  });

  test('Packages: reject computed installExt and identify file and byte limits before downloading resources', async t => {
    const responses = new Map();
    github(responses, repo, { 'kit.nimble': 'installExt = @["nim"] & extras', 'kit.nim': 'discard' });
    const { requests, error, download } = await setup(t, '', responses);
    await download();
    await error('Unsupported Nimble installExt');
    const tree = github(responses, repo, { 'kit.nim': 'discard' });
    tree.push({ path: 'fonts/huge.ttf', type: 'blob', size: 65 * 1024 * 1024 });
    await download();
    await error('65.00 MiB requested, maximum 64 MiB');
    tree.pop();
    for (let i = 0; i < 4096; i++) tree.push({ path: `data/${i}.bin`, type: 'blob', size: 1 });
    await download();
    await error('4097 files requested, maximum 4096');
    assert.ok(!requests.some(url => url.includes(`/${sha}/`) && !url.endsWith('kit.nimble')));
  });

  test('Packages: removing and reinstalling a pinned tree reuses its metadata but never substitutes HEAD', async t => {
    const responses = new Map();
    github(responses, repo, { 'kit.nim': 'discard' }, sha);
    const { page, download, remove, requests } = await setup(t, `#b=&p=kit@${sha}`, responses);
    await download();
    await remove.waitFor();
    await remove.click();
    await remove.waitFor({ state: 'hidden' });
    await page.goto(page.url().split('#')[0] + '#b=&v=2.4.4&p=kit@' + sha);
    await page.getByText('1 missing', { exact: true }).waitFor();
    await page.click('#packages');
    await download();
    await remove.waitFor();
    assert.equal(requests.filter(url => url === api(repo, sha)).length, 1);
    assert.equal(requests.filter(url => url === raw(sha, 'kit.nim')).length, 2);
    assert.ok(!requests.includes(api(repo)));
  });

  test('Packages: retry an interrupted file without fetching completed files again', async t => {
    const responses = new Map();
    github(responses, repo, { 'kit.nim': 'discard', 'font.ttf': 'font' });
    const { page, requests, download, remove } = await setup(t, '', responses);
    let interrupted = 0;
    await page.route(raw(sha, 'font.ttf'), route => {
      interrupted++;
      return route.abort('connectionreset');
    }, { times: 1 });
    await download();
    await remove.waitFor();
    assert.equal(interrupted, 1);
    assert.deepEqual(requests.sort(), [registry, api(repo), raw(sha, 'kit.nim'), raw(sha, 'font.ttf')].sort());
  });

  test('Packages: large GUI inputs get a bounded startup extension, not a longer console deadline',
    { skip: !packages.some(p => p.linux && p.id === '2.4.4') }, async t => {
      const responses = new Map();
      github(responses, repo, { 'kit.nim': 'discard', 'font.ttf': Buffer.alloc(4 * 1024 * 1024) });
      const { page, download, remove } = await setup(t, '#v=2.4.4', responses);
      await download();
      await remove.waitFor();
      await page.click('#close-packages');
      await page.selectOption('.runtime', 'linux');
      await page.clock.install();
      for (const seconds of [30, 120]) {
        if (seconds === 120) await page.check('.linux-display');
        await page.route('**/assets/worker.js?*', async route => {
          await page.clock.fastForward(31000);
          if (seconds === 120) {
            assert.doesNotMatch(await page.innerText('.state'), /Failed/);
            await page.clock.fastForward(90000);
          }
          await route.continue();
        }, { times: 1 });
        await page.click('#run');
        await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
        assert.match(await page.textContent('.output'), new RegExp(`timed out after ${seconds} seconds`));
      }
    });

  test('Packages: show both the quota reset and the independent CDN repository limit', async t => {
    const responses = new Map();
    responses.set(api(repo, sha), { status: 403, headers: { ...headers,
      'access-control-expose-headers': '*', 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '60',
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1450) } });
    responses.set(listing(sha), { status: 403, json: { message: 'Package size exceeded the configured limit of 50 MB.' } });
    const { download, error, requests } = await setup(t, `#b=&p=kit@${sha}`, responses);
    await download();
    await error(/rate limit reached \(60\/60\).*Retry in 25 min.*jsDelivr.*50 MB/);
    assert.deepEqual(requests, [registry, api(repo, sha), listing(sha)]);
  });

  for (const ref of [sha, 'v1.2.3']) {
    test(`Packages: rate-limited ${ref === sha ? 'commit' : 'tag'} checks exact CDN metadata and resource bytes`, async t => {
      const responses = new Map();
      const source = 'discard', font = Buffer.from([42, 0, 255]);
      const files = [{ name: '/kit.nim', size: source.length, hash: hash(source) },
        { name: '/font.ttf', size: font.length, hash: hash(font) }];
      const metadata = { type: 'gh', name: repo, version: '2.0.0', files };
      responses.set(api(repo, ref), { status: 403, headers: { ...headers,
        'access-control-expose-headers': '*', 'x-ratelimit-remaining': '0', 'x-ratelimit-limit': '60', 'retry-after': '90' } });
      responses.set(listing(ref), { json: metadata });
      const exact = ref === sha ? ref : 'refs/tags/' + ref;
      responses.set(raw(exact, 'kit.nim'), { body: source });
      responses.set(raw(exact, 'font.ttf'), { body: Buffer.alloc(3) });
      const { page, download, remove, error, requests } = await setup(t, `#b=&p=kit@${ref}`, responses);
      await download();
      await error(/rate limit reached \(60\/60\).*Retry in 2 min.*different repository or version/);
      assert.deepEqual(requests, [registry, api(repo, ref), listing(ref)]);
      metadata.version = ref.replace(/^v/, '');
      await download();
      await error('Checksum mismatch: font.ttf');
      responses.set(raw(exact, 'font.ttf'), { body: font });
      await download();
      await remove.waitFor();
      const { locks } = await snapshot(page);
      if (ref === sha) assert.equal(locks.kit, sha);
      else {
        assert.match(locks.kit, /^tag-v1\.2\.3:[a-f0-9]{64}$/);
        await remove.click();
        await page.locator('#package-status').filter({ hasText: '0 installed' }).waitFor();
        await page.goto(page.url().split('#')[0] + '#b=&p=kit&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'));
        await page.getByText('1 missing', { exact: true }).waitFor();
        await page.click('#packages');
        files[1].hash = hash('drift');
        await download();
        await error('jsDelivr listing changed');
        assert.equal(requests.at(-1), listing(ref));
      }
      assert.ok(!requests.some(url => url.includes('HEAD')));
    });
  }
};
