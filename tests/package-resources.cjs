module.exports = ({ test, assert, open, run, setSource, packages, root }) => {
  const crypto = require('node:crypto');
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');
  const hash = (data) => crypto.createHash('sha256').update(data).digest('base64');
  const sha = '1'.repeat(40);
  const repo = 'example/kit';
  const registry = 'https://raw.githubusercontent.com/nim-lang/packages/master/packages.json';
  const api = (name, ref = 'HEAD') => `https://api.github.com/repos/${name}/git/trees/${ref}?recursive=1`;
  const listing = (ref) => `https://data.jsdelivr.com/v1/packages/gh/${repo}@${ref}?structure=flat`;
  const raw = (ref, path) => `https://raw.githubusercontent.com/${repo}/${ref}/${path}`;
  const headers = { 'access-control-allow-origin': '*' };
  const index = ['kit', 'helper', 'extra'].map((name) => ({
    name,
    method: 'git',
    url: `https://github.com/example/${name}`,
  }));
  const snapshot = (page) =>
    page.evaluate(async () => {
      const { packageLocks, packageSnapshot } = await import(window.workspace);
      return { locks: packageLocks(), names: packageSnapshot().map((pkg) => pkg.name) };
    });

  async function setup(t, fragment, responses) {
    const page = await open(t, fragment);
    const requests = [];
    responses.set(registry, { json: index });
    await page.context().route(/^https:\/\//, (route) => {
      const url = route.request().url();
      requests.push(url);
      return route.fulfill({ headers, ...(responses.get(url) || { status: 404 }) });
    });
    await page.click('#packages');
    const row = page.locator('#package-list .entry').filter({ hasText: 'example/kit' });
    const download = () => row.getByText('Download', { exact: true }).click();
    const remove = row.getByText('Remove', { exact: true });
    const error = (hasText) => page.locator('#package-status.failed').filter({ hasText }).waitFor();
    return { page, requests, download, remove, error };
  }

  function github(responses, name, files, ref = 'HEAD', revision = sha) {
    const tree = Object.entries(files).map(([path, body]) => {
      responses.set(new URL(`https://raw.githubusercontent.com/${name}/${revision}/${path}`).href, { body });
      return { type: 'blob', path, size: Buffer.byteLength(body) };
    });
    responses.set(api(name, ref), { json: { tree, sha: revision } });
    return tree;
  }

  function linuxRun(page, source, resources, id = '2.4.4', cases) {
    return page.evaluate(
      async ({ id, source, resources, cases }) => {
        const { catalog } = await import(window.workspace);
        const compiler = (await catalog(() => {})).find((p) => p.id === id);
        const files = Object.entries(resources).map(([path, text]) => ({ path, data: new Blob([text]) }));
        return compiler.start(source, 'run', '', {
          linux: { mode: 'single' },
          packages: [{ name: 'kit', files }],
          cases,
        });
      },
      { id, source, resources, cases },
    );
  }

  const series = new Set();
  for (const pkg of packages.filter((p) => p.linux && p.packageC !== false)) {
    const release = pkg.revision ? pkg.id : pkg.version.split('.').slice(0, 2).join('.');
    if (series.has(release)) continue;
    series.add(release);
    test(`Packages: Linux .compile on Nim ${pkg.id}`, async (t) => {
      const page = await open(t);
      const result = await linuxRun(
        page,
        'import kit\necho answer()',
        {
          'kit.nim': '{.compile: "answer.c".}\nproc answer*(): cint {.importc.}',
          'answer.c': 'int answer(void) { return 42; }',
        },
        pkg.id,
      );
      assert.equal(result.output, '42\n', result.stderr);
      assert.equal(pkg.bridgeVersion, 1);
      assert.equal(pkg.packageC, true);
    });
  }

  const linux = { skip: !packages.some((p) => p.linux && p.id === '2.4.4') };
  test('Packages: Linux never truncates the selected C source path', linux, async (t) => {
    const page = await open(t);
    const path = ('a'.repeat(199) + '/').repeat(5) + 'fffffhi.c';
    assert.equal(Buffer.byteLength('/packages/kit/' + path), 1023);
    const compile = (selected, includeShort = true) =>
      linuxRun(page, 'import kit\necho fromC()', {
        'kit.nim': `{.compile: "${selected}".}\nproc fromC*(): cint {.importc.}`,
        ...(includeShort ? { [path]: 'int fromC(void) { return 11; }' } : {}),
        ...(selected === path ? {} : { [selected]: 'int fromC(void) { return 42; }' }),
      });
    const valid = await compile(path);
    assert.equal(valid.output, '11\n', valid.stderr);
    for (const includeShort of [true, false]) {
      const long = await compile(path + '.c', includeShort);
      assert.equal(long.code, 1, long.output);
      assert.match(long.stderr, /1023 bytes/);
    }
  });

  test('Packages: Linux rejects ambiguous header paths at the TinyCC limit', linux, async (t) => {
    const page = await open(t);
    const path = ('a'.repeat(199) + '/').repeat(5) + 'fffffhi.h';
    const result = await linuxRun(
      page,
      `proc fromC(): cint {.importc, header: "/packages/kit/${path}.h".}\necho fromC()`,
      {
        [path]: 'static int fromC(void) { return 11; }',
        [path + '.h']: 'static int fromC(void) { return 42; }',
      },
    );
    assert.equal(result.code, 1, result.output);
    assert.match(result.stderr, /1023 bytes/);
  });

  test('Packages: Linux explains a missing package C list on older Nim bridges', linux, async (t) => {
    const page = await open(t);
    const entries = structuredClone(packages);
    const pkg = entries.find((p) => p.id === '2.4.4');
    delete pkg.bridgeVersion;
    pkg.packageC = false;
    await page.route('**/compilers/index.json', (route) => route.fulfill({ json: entries }));
    const source = 'import kit\necho fromC()';
    const files = {
      'kit.nim': '{.compile: "answer.c".}\nproc fromC*(): cint {.importc.}',
      'answer.c': 'int fromC(void) { return 42; }',
    };
    // Some unversioned builds did report nonempty lists.
    const supported = await linuxRun(page, source, files);
    assert.equal(supported.output, '42\n', supported.stderr);
    assert.equal(supported.bridgeWarning, undefined);

    // Hide the report as in the older bridge, keeping the real Nim and TinyCC builds.
    const js =
      readFileSync(resolve(root, 'artifacts/sha256', pkg.files['nim.js'].sha256, 'nim.js'), 'utf8') +
      `
const createNim = self.createTool;
self.createTool = async (options) => {
  const nim = await createNim(options);
  const read = nim.FS.readdir;
  nim.FS.readdir = (path) => read(path).filter((name) => name !== 'package-c');
  return nim;
};`;
    pkg.files['nim.js'] = {
      sha256: crypto.createHash('sha256').update(js).digest('hex'),
      size: Buffer.byteLength(js),
    };
    await page.route('**/artifacts/sha256/' + pkg.files['nim.js'].sha256 + '/nim.js', (route) =>
      route.fulfill({ body: js }),
    );
    const old = await linuxRun(page, source, files);
    assert.equal(old.code, 1);
    assert.match(old.stderr, /undefined symbol 'fromC'/);
    assert.match(old.stderr, /Nim bridge.*\.compile.*rebuild/i);

    const ambiguous = await linuxRun(page, 'proc missing(): cint {.importc.}\necho missing()', {
      'unused.c': 'int unused(void) { return 1; }',
    });
    assert.match(ambiguous.stderr, /undefined symbol 'missing'/);
    assert.match(ambiguous.stderr, /If your package uses/);

    const header = await linuxRun(
      page,
      'proc answer(): cint {.importc, header: "/packages/kit/a.h".}\necho answer()',
      {
        ...files,
        'a.h': 'static int answer(void) { return 7; }',
      },
    );
    assert.equal(header.output, '7\n', header.stderr);
    assert.equal(header.stderr, '');
    assert.match(header.bridgeWarning, /If your package uses/);

    const unrelated = await linuxRun(page, 'proc missing(): cint {.importc.}\necho missing()', {});
    assert.match(unrelated.stderr, /undefined symbol 'missing'/);
    assert.doesNotMatch(unrelated.stderr, /Nim bridge/);

    pkg.bridgeVersion = 1;
    pkg.packageC = true;
    const broken = await linuxRun(page, source, files);
    assert.match(broken.stderr, /Nim bridge.*missing.*package C list/i);
    assert.doesNotMatch(broken.stderr, /undefined symbol/);
  });

  test('Packages: Linux Run and test cases keep build inputs private', linux, async (t) => {
    const page = await open(t);
    const files = { 'kit.h': 'static int answer(void) { return 42; }' };
    const source = `import std/os
const header = "/packages/kit/kit.h"
static: doAssert staticRead(header).len > 0
proc answer(): cint {.importc, header: header.}
echo answer(), " ", fileExists("/tmp/1.c"), " ", fileExists("/tmp/nimbase.h"), " ", fileExists(header)
doAssert not fileExists("/tmp/marker")
writeFile("/tmp/marker", "x")`;
    const expected = '42 false false false\n';
    const single = await linuxRun(page, source, files);
    assert.equal(single.output, expected, single.stderr);
    const tests = await linuxRun(page, source, files, '2.4.4', Array(2).fill({ input: '', expected }));
    assert.deepEqual(
      tests.cases.map((item) => [item.code, item.actual]),
      [
        [0, expected],
        [0, expected],
      ],
      tests.stderr,
    );
  });

  test(
    'Packages: long Linux paths support textual C includes without compiling unused units',
    linux,
    async (t) => {
      const page = await open(t);
      const file = 'f'.repeat(121) + '.c';
      const unused = {
        ['other' + file]: '#error not selected',
        ['ф'.repeat(130) + '.c']: 'unused',
        [('d'.repeat(200) + '/').repeat(20) + 'f'.repeat(60) + '.c']: 'too deep',
      };
      const echo = await linuxRun(page, 'echo 42', unused);
      assert.equal(echo.output, '42\n', echo.stderr);
      const path = 'folder/'.repeat(40) + file;
      const result = await linuxRun(page, 'import kit\necho answer()', {
        ...unused,
        'kit.nim': '{.compile: "answer.c".}\nproc answer*(): cint {.importc.}',
        'answer.c': `#include "${path}"`,
        [path]: 'int answer(void) { return 42; }',
      });
      assert.equal(result.output, '42\n', result.stderr);
    },
  );

  test('Packages: the worker also rejects invalid cached package paths', linux, async (t) => {
    const page = await open(t);
    const bad = await linuxRun(page, 'echo 42', { '../tmp/1.c': 'malformed' });
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Invalid package/);
  });

  test('Packages: preserve mixed-case includes, spaces and Unicode in both toolchains', linux, async (t) => {
    const responses = new Map();
    github(responses, repo, {
      'kit.nimble': 'installExt = @["h", "inc", "icon", "c"]',
      'kit.nim': `import std/os
const icon = staticRead("данные/1 2.icon")
const header = currentSourcePath.parentDir / "kit.H"
proc answer*(): cint {.importc, header: header.}
const first* = ord(icon[0])`,
      'kit.H': '#include "вложено/answer 2.inc"',
      'вложено/answer 2.inc': 'static int answer(void) { return 42; }',
      'данные/1 2.icon': Buffer.from([255, 0]),
      'bad/../x.h': 'traversal',
      'win.C': '#error not C',
      ['ф'.repeat(130) + '.c']: '#error overlong',
    });
    const { page, requests, download, remove } = await setup(t, '#v=2.4.4', responses);
    await download();
    await remove.waitFor();
    await page.click('#close-packages');
    page.setDefaultTimeout(35000);
    await setSource(page, 'import kit\necho first, " ", answer()');
    for (const target of ['wasi', 'linux']) {
      await page.selectOption('.runtime', target);
      await run(page);
      assert.equal(await page.textContent('.output'), '255 42\n');
    }
    assert.ok(!requests.some((url) => /x\.h|win\.C/.test(url)));
    await page.click('#packages');
    assert.match(await page.textContent('#package-list'), /Skipped .*win\.C/);
    assert.match(await page.textContent('#package-list'), /255 bytes/);
  });

  test(
    'Packages: binary staticRead, C headers on both targets and only selected Linux .compile units',
    linux,
    async (t) => {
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
      assert.ok(!requests.some((url) => /unsafe|outside|ignore|\.nims|other\.icon/.test(url)));
      await page.click('#close-packages');
      await page.reload();
      await page.waitForSelector('#run:enabled');
      await setSource(page, 'import kit\nshow()');
      page.setDefaultTimeout(35000);
      for (const [target, output] of [
        ['wasi', ''],
        ['linux', '43\n'],
      ]) {
        await page.selectOption('.runtime', target);
        await run(page);
        assert.equal(await page.textContent('.output'), '3 0 255 42 OK\n' + output);
      }
    },
  );

  test('Packages: non-registry repositories require approval and cannot substitute registered dependencies', async (t) => {
    const responses = new Map();
    const kit = (url) => github(responses, repo, { 'kit.nimble': `requires "${url}"`, 'kit.nim': 'discard' });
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
      page.once('dialog', async (d) => {
        assert.match(d.message(), /other\/util/);
        await (accept ? d.accept() : d.dismiss());
      });
      await download();
      if (!accept) {
        await error('not approved');
        assert.ok(!requests.some((url) => url.includes('/other/')));
        assert.deepEqual((await snapshot(page)).names, []);
      }
    }
    await remove.waitFor();
    assert.deepEqual((await snapshot(page)).names, ['kit', 'util']);
    await remove.click();
    await page.locator('#package-status').filter({ hasText: '0 installed' }).waitFor();
  });

  for (const [first, second] of [
    ['Util', 'util'],
    ['util', 'Util'],
  ]) {
    test(`Packages: an external ${first} pin survives installing ${second} through another root`, async (t) => {
      const responses = new Map();
      for (const [root, name] of Object.entries({ kit: first, helper: second })) {
        const files = {
          [root + '.nimble']: `requires "https://github.com/other/${name}"`,
          [root + '.nim']: 'discard',
        };
        for (const ref of ['HEAD', sha]) {
          github(responses, 'example/' + root, files, ref);
          github(responses, 'other/' + name, { 'util.nim': 'discard' }, ref);
        }
      }
      const { page, requests, download, remove } = await setup(t, '#b=', responses);
      let approvals = 0;
      page.on('dialog', (dialog) => {
        approvals++;
        return dialog.accept();
      });
      await download();
      await remove.waitFor();
      async function installHelper(target) {
        const row = target.locator('#package-list .entry').filter({ hasText: 'example/helper' });
        await row.getByText('Download', { exact: true }).click();
        await row.getByText('Remove', { exact: true }).waitFor();
      }
      await installHelper(page);
      assert.equal(approvals, 1);
      assert.ok(!requests.includes(api('other/' + second)));
      const state = await snapshot(page);
      assert.deepEqual(state.names, ['kit', 'helper', first]);
      assert.deepEqual(state.locks, { kit: sha, helper: sha, [first]: sha });

      // On another device install the second root first, using only the saved pin.
      const pins = Buffer.from(JSON.stringify(state.locks)).toString('base64url');
      const fresh = await setup(t, '#b=&p=kit,helper&r=' + pins, responses);
      fresh.page.once('dialog', (dialog) => dialog.accept());
      await installHelper(fresh.page);
      assert.ok(fresh.requests.includes(api('other/' + second, sha)));
      assert.deepEqual((await snapshot(fresh.page)).locks, state.locks);
    });
  }

  for (const action of ['Retry', 'Download', 'Remove']) {
    test(`Packages: ${action} keeps the external pin when another tab cached a different spelling`, async (t) => {
      const responses = new Map();
      const pin = 'b'.repeat(40);
      const kit = { 'kit.nimble': 'requires "https://github.com/other/Util"', 'kit.nim': 'discard' };
      for (const ref of [sha, 'HEAD']) github(responses, repo, kit, ref);
      github(responses, 'example/helper', {
        'helper.nimble': 'requires "https://github.com/other/util"',
        'helper.nim': 'discard',
      });
      github(responses, 'example/extra', { 'extra.nim': 'discard' });
      github(responses, 'other/util', { 'util.nim': 'discard' });
      github(responses, 'other/Util', { 'util.nim': 'echo 1' }, pin, pin);
      const pins = Buffer.from(JSON.stringify({ kit: sha, Util: pin })).toString('base64url');
      const { page, download, remove, error } = await setup(t, '#b=&p=kit&r=' + pins, responses);
      const other = await page.context().newPage();
      const row = (tab, name) => tab.locator('#package-list .entry').filter({ hasText: 'example/' + name });
      async function install(tab, name) {
        await row(tab, name).getByText('Download', { exact: true }).click();
        await row(tab, name).getByText('Remove', { exact: true }).waitFor();
      }
      if (action === 'Remove') await install(page, 'extra');
      await other.goto(page.url().split('#')[0] + '#b=');
      await other.click('#packages');
      other.once('dialog', (dialog) => dialog.accept());
      await install(other, 'helper');
      if (action === 'Retry') {
        page.once('dialog', (dialog) => dialog.accept());
        await download();
        await error('installed in another tab');
        await download();
      } else {
        await install(other, 'kit');
        await row(page, 'extra').getByText(action, { exact: true }).click();
      }
      await remove.waitFor();
      const state = await snapshot(page);
      assert.equal(state.locks.util, pin);
      assert.ok(!state.names.includes('util'));
      await page.getByText('Replace', { exact: true }).waitFor();
    });
  }

  test('Packages: reject computed installExt and identify file and byte limits before downloading resources', async (t) => {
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
    assert.ok(!requests.some((url) => url.includes(`/${sha}/`) && !url.endsWith('kit.nimble')));
  });

  test('Packages: removing and reinstalling a pinned tree reuses its metadata but never substitutes HEAD', async (t) => {
    const responses = new Map();
    github(responses, repo, { 'kit.nim': 'discard' }, sha);
    const { page, download, remove, requests } = await setup(t, `#b=&p=kit@${sha}`, responses);
    await download();
    await remove.waitFor();
    await remove.click();
    await remove.waitFor({ state: 'hidden' });
    page.once('dialog', (dialog) => dialog.accept());
    await page.goto(page.url().split('#')[0] + '#b=&v=2.4.4&p=kit@' + sha);
    await page.getByText('1 missing', { exact: true }).waitFor();
    await page.click('#packages');
    await download();
    await remove.waitFor();
    assert.equal(requests.filter((url) => url === api(repo, sha)).length, 1);
    assert.equal(requests.filter((url) => url === raw(sha, 'kit.nim')).length, 2);
    assert.ok(!requests.includes(api(repo)));
  });

  test('Packages: reject malformed Git and CDN metadata before downloading any source', async (t) => {
    const responses = new Map();
    const tree = github(responses, repo, { 'kit.nim': 'discard' });
    tree.push({ type: 'tree', path: 'docs', mode: 1 });
    const { download, requests, error, remove } = await setup(t, '', responses);
    await download();
    await error(/kit:/);
    responses.set(api(repo), { status: 429 });
    responses.set(listing('HEAD'), { json: { files: [{ name: '/kit.nim', size: 7, hash: false }] } });
    await download();
    await error(/jsDelivr fallback failed/);
    assert.deepEqual(requests, [registry, api(repo), api(repo), listing('HEAD')]);
    github(responses, repo, { 'kit.nim': 'discard' });
    await download();
    await remove.waitFor();
  });

  test('Packages: retry an interrupted file without fetching completed files again', async (t) => {
    const responses = new Map();
    github(responses, repo, { 'kit.nim': 'discard', 'font.ttf': 'font' });
    const { page, requests, download, remove } = await setup(t, '', responses);
    let interrupted = 0;
    // Keep the one-shot reset on the same router as the retry response.
    await page.context().route(
      raw(sha, 'font.ttf'),
      (route) => {
        interrupted++;
        return route.abort('connectionreset');
      },
      { times: 1 },
    );
    await download();
    await remove.waitFor();
    assert.equal(interrupted, 1);
    assert.deepEqual(
      requests.sort(),
      [registry, api(repo), raw(sha, 'kit.nim'), raw(sha, 'font.ttf')].sort(),
    );
  });

  test(
    'Packages: large GUI inputs get a bounded startup extension, not a longer console deadline',
    { skip: !packages.some((p) => p.linux && p.id === '2.4.4') },
    async (t) => {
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
        await page.route(
          /\/worker(?:-[\w-]+)?\.js(?:\?|$)/,
          async (route) => {
            await page.clock.fastForward(31000);
            if (seconds === 120) {
              assert.doesNotMatch(await page.innerText('.state'), /Failed/);
              await page.clock.fastForward(90000);
            }
            await route.continue();
          },
          { times: 1 },
        );
        await page.click('#run');
        await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
        assert.match(await page.textContent('.output'), new RegExp(`timed out after ${seconds} seconds`));
      }
    },
  );

  test('Packages: show both the quota reset and the independent CDN repository limit', async (t) => {
    const responses = new Map();
    responses.set(api(repo, sha), {
      status: 403,
      headers: {
        ...headers,
        'access-control-expose-headers': '*',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-limit': '60',
        'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1450),
      },
    });
    responses.set(listing(sha), {
      status: 403,
      json: { message: 'Package size exceeded the configured limit of 50 MB.' },
    });
    const { download, error, requests } = await setup(t, `#b=&p=kit@${sha}`, responses);
    await download();
    await error(/rate limit reached \(60\/60\).*Retry in 25 min.*jsDelivr.*50 MB/);
    assert.deepEqual(requests, [registry, api(repo, sha), listing(sha)]);
  });

  test('Packages: old CDN listings cannot acquire newly supported paths', async (t) => {
    const responses = new Map();
    const entries = [
      ['kit.nim', 'discard'],
      ['kit.h', '/* header */'],
    ];
    const files = [...entries, ['new data.bin', 'new'], ['данные.txt', 'x']].map(([path, body]) => ({
      name: '/' + path,
      hash: hash(body),
      size: Buffer.byteLength(body),
    }));
    const pinned = entries.map(([path, body]) => [path, hash(body)]).sort();
    const kit = 'cdn-' + crypto.createHash('sha256').update(JSON.stringify(pinned)).digest('hex');
    const pins = Buffer.from(JSON.stringify({ kit })).toString('base64url');
    const base = `https://cdn.jsdelivr.net/gh/${repo}@HEAD/`;
    responses.set(listing('HEAD'), { json: { files } });
    for (const [path, body] of entries) responses.set(base + path, { body });
    const { requests, download, remove } = await setup(t, '#b=&p=kit&r=' + pins, responses);
    await download();
    await remove.waitFor();
    assert.deepEqual(requests.sort(), [registry, listing('HEAD'), base + 'kit.nim', base + 'kit.h'].sort());
  });

  for (const ref of [sha, 'v1.2.3']) {
    test(`Packages: rate-limited ${ref === sha ? 'commit' : 'tag'} checks exact CDN metadata and resource bytes`, async (t) => {
      const responses = new Map();
      const source = 'discard',
        font = Buffer.from([42, 0, 255]);
      const files = [
        { name: '/kit.nim', size: source.length, hash: hash(source) },
        { name: '/font.ttf', size: font.length, hash: hash(font) },
      ];
      const metadata = { type: 'gh', name: repo, version: '2.0.0', files };
      responses.set(api(repo, ref), {
        status: 403,
        headers: {
          ...headers,
          'access-control-expose-headers': '*',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-limit': '60',
          'retry-after': '90',
        },
      });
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
      if (ref === sha) {
        assert.equal(locks.kit, sha);
        // A commit can point to a tree whose ID differs from the CDN's commit pin.
        responses.set(api(repo, ref), { json: { sha: 'a'.repeat(40), tree: [] } });
        const pin = Buffer.from(JSON.stringify(locks)).toString('base64url');
        const fresh = await setup(t, `#b=&p=kit@${ref}&r=${pin}`, responses);
        await fresh.download();
        await fresh.remove.waitFor();
        assert.deepEqual(await snapshot(fresh.page), { names: ['kit'], locks });
        assert.ok(fresh.requests.includes(listing(ref)));
        assert.ok(!fresh.requests.some((url) => url.includes('HEAD')));

        // Removing the direct selection keeps the pin when a parent still needs kit.
        github(
          responses,
          'example/helper',
          { 'helper.nimble': 'requires "kit"', 'helper.nim': 'discard' },
          sha,
        );
        const pins = { helper: sha, ...locks };
        const shared = Buffer.from(JSON.stringify(pins)).toString('base64url');
        const indirect = await setup(t, `#b=&p=helper&r=${shared}`, responses);
        const helper = indirect.page.locator('#package-list .entry').filter({ hasText: 'example/helper' });
        await helper.getByText('Download', { exact: true }).click();
        await helper.getByText('Remove', { exact: true }).waitFor();
        assert.deepEqual(await snapshot(indirect.page), { names: ['helper', 'kit'], locks: pins });
        assert.ok(indirect.requests.includes(listing(ref)));
        assert.ok(!indirect.requests.some((url) => url.includes('HEAD')));
      } else {
        assert.match(locks.kit, /^tag-v1\.2\.3:[a-f0-9]{64}$/);
        await remove.click();
        await page.locator('#package-status').filter({ hasText: '0 installed' }).waitFor();
        page.once('dialog', (dialog) => dialog.accept());
        await page.goto(
          page.url().split('#')[0] +
            '#b=&p=kit&r=' +
            Buffer.from(JSON.stringify(locks)).toString('base64url'),
        );
        await page.getByText('1 missing', { exact: true }).waitFor();
        await page.click('#packages');
        files[1].hash = hash('drift');
        await download();
        await error('jsDelivr listing changed');
        assert.equal(requests.at(-1), listing(ref));
      }
      assert.ok(!requests.some((url) => url.includes('HEAD')));
    });
  }
};
