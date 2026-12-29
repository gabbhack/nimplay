const { after, before } = require('node:test');
const { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { tmpdir } = require('node:os');

if (!process.env.NIMPLAY_PREVIOUS_SITE) throw Error('Set NIMPLAY_PREVIOUS_SITE to the previous site build.');
const previous = resolve(process.env.NIMPLAY_PREVIOUS_SITE);
const current = resolve(__dirname, '..', process.env.NIMPLAY_SITE || 'dist');
const changed = !readFileSync(join(previous, 'sw.js')).equals(readFileSync(join(current, 'sw.js')));

// Each build records its own object destination. A recovered Pages tree
// need not have the original builder's inventory.json alongside it.
const bases = new Set();
for (const build of [previous, current]) {
  const match = /^const externalWabt = (\{.*\});$/m.exec(readFileSync(join(build, 'sw.js'), 'utf8'));
  if (match) bases.add(new URL('../', JSON.parse(match[1]).url).href);
}

let objects;
if (bases.size) {
  const { startObjects } = require('./split-server.cjs');
  before(async () => {
    const local = [...bases].find((base) => base.startsWith('http://127.0.0.1:'));
    objects = await startObjects({ artifactBase: local || 'http://127.0.0.1:0/artifacts/sha256/' });
  });
  after(() => objects?.close());
}

async function serveObjects(context) {
  if (!objects) return;
  // Keep the shipped bytes, CORS origin and browser cache keys intact.
  // Never send a rehearsal request to the actual release host.
  await context.route(/^https?:/, async (route) => {
    const url = route.request().url();
    if (url.startsWith(fixtures.url)) return route.continue();
    const base = [...bases].find((base) => url.startsWith(base));
    if (!base) return route.abort();
    if (base === objects.base) return route.continue();
    const response = await context.request.get(objects.base + url.slice(base.length));
    try {
      await route.fulfill({ response });
    } finally {
      await response.dispose();
    }
  });
}

// Serve each complete release at the same origin, without changing either build.
const dir = mkdtempSync(join(tmpdir(), 'nimplay-upgrade-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const site = join(dir, 'site');
function publish(build) {
  symlinkSync(build, site + '.next', 'dir');
  renameSync(site + '.next', site);
}
publish(previous);
process.env.NIMPLAY_SITE = site;
const fixtures = require('./fixtures.cjs');
const { test, assert, run, source, setSource, sharedProject } = fixtures;
const open = (t, fragment) => fixtures.open(t, fragment, { configure: serveObjects });

const pins = { greeting: 'a'.repeat(40) };
const pinned = '#b=&p=greeting&r=' + Buffer.from(JSON.stringify(pins)).toString('base64url');

async function share(page, legacy = false) {
  await page.click('#share', { modifiers: legacy ? ['Shift'] : [] });
  await page.getByText('Link copied', { exact: true }).waitFor();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const project = await sharedProject(link);
  assert.deepEqual(project.packages, ['greeting']);
  assert.deepEqual(project.locks, pins);
  return link.href;
}

async function offlinePage(page, url, build) {
  const response = await page.goto(url);
  assert.ok(response.fromServiceWorker());
  assert.ok(
    (await response.text()) === readFileSync(join(build, 'index.html'), 'utf8'),
    'Offline HTML from ' + build,
  );
  await page.waitForSelector('#run:enabled');
  const catalog = await page.evaluate(async () => (await fetch('compilers/index.json')).text());
  assert.ok(
    catalog === readFileSync(join(build, 'compilers/index.json'), 'utf8'),
    'Offline catalog from ' + build,
  );
}

const compiler = '2.4.4';
const program = '#b=ZWNobyA0Mg&v=' + compiler;
function runFiles(build) {
  const catalog = JSON.parse(readFileSync(join(build, 'compilers/index.json')));
  const nim = catalog.find((item) => item.id === compiler);
  assert.ok(nim, 'Both sites need Nim ' + compiler);
  return Object.entries(nim.files)
    .filter(([name]) => name !== 'stdlib.json')
    .map(([name, meta]) => `${meta.sha256}/${name}`);
}

async function runProgram(page) {
  await run(page);
  assert.equal(await page.textContent('.output'), '42\n');
}

test('Offline: upgrade and rollback preserve open tabs, drafts, saved projects and pinned links', async (t) => {
  let page = await open(t);
  const url = page.url();
  const context = page.context();
  await context.grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.click('#manage');
  const row = page
    .locator('#inventory .entry')
    .filter({ has: page.getByText('Nim ' + compiler, { exact: true }) });
  await row.getByText('Download', { exact: true }).click();
  await row.getByText(/^Downloaded/).waitFor();
  await page.click('#offline');
  await page.getByRole('button', { name: 'Disable offline' }).waitFor();
  await page.click('#dismiss');
  const disconnect = (route) => route.abort('internetdisconnected');
  async function offline(enabled) {
    // Chromium can still send service worker requests while offline.
    if (enabled) await context.route('**/*', disconnect);
    else await context.unroute('**/*', disconnect);
    await context.setOffline(enabled);
  }

  for (const [from, to, name, prefix] of [
    [previous, current, 'Previous', '#z='],
    [current, previous, 'Current', '#b='],
  ]) {
    const draft = 'echo "draft ' + name + '"';
    const project = 'echo "' + name + '"';
    const shared = (prefix === '#z=' ? '# hello 🌍\n'.repeat(200) : '') + project + ' # shared';
    await setSource(page, draft);
    await page.click('#projects');
    await page.click('#close-projects');

    publish(to);
    // Python serves a false 304 for a restored sw.js with an older timestamp.
    // Clear Chromium's HTTP cache while keeping the installed offline shell.
    await (await context.newCDPSession(page)).send('Network.clearBrowserCache');
    const registration = await page.evaluateHandle(async () =>
      (await navigator.serviceWorker.ready).update(),
    );
    if (changed) await page.waitForFunction((reg) => reg.waiting?.state === 'installed', registration);

    // Keep the first tab open. A second offline tab must still get the outgoing shell.
    await offline(true);
    const control = await context.newPage();
    await offlinePage(control, url + program, from);
    await runProgram(control);
    await control.close();
    const sender = await context.newPage();
    await offlinePage(sender, url + pinned, from);
    await setSource(sender, project);
    await sender.click('#projects');
    await sender.fill('#project-name', name);
    await sender.click('#save-project');
    await sender.click('#close-projects');
    await setSource(sender, shared);
    // A previous offline release can only open legacy fragments.
    const link = await share(sender, true);
    assert.ok(new URL(link).hash.startsWith(prefix));
    await sender.close();

    // Unloading the last controlled document lets the waiting worker activate.
    await page.close();
    page = await context.newPage();
    await offlinePage(page, url, to);
    assert.equal(await source(page), draft);
    await page.click('#projects');
    await page.getByRole('button', { name: 'Open ' + name }).click();
    assert.equal(await source(page), project);
    await share(page);
    const recipient = await context.newPage();
    await offlinePage(recipient, link, to);
    assert.equal(await source(recipient), shared);
    const reshared = await share(recipient);
    if (to === current) {
      assert.ok(new URL(reshared).hash.startsWith('#c=1.'));
      const compact = await context.newPage();
      await offlinePage(compact, reshared, current);
      assert.equal(await source(compact), shared);
      await compact.close();
    }
    await recipient.close();

    const available = runFiles(from);
    const missing = runFiles(to).filter((path) => !available.includes(path));
    const probe = await context.newPage();
    const downloads = [];
    probe.on('request', (req) => {
      const { pathname, searchParams } = new URL(req.url());
      const name = pathname.split('/').at(-1);
      if (pathname.includes('/artifacts/sha256/')) downloads.push(pathname.split('/').slice(-2).join('/'));
      else if (pathname.includes('/compilers/') && searchParams.has('v'))
        downloads.push(searchParams.get('v') + '/' + name);
    });
    await offlinePage(probe, url + program, to);
    assert.deepEqual(downloads, []);
    if (missing.length) {
      await probe.click('#run');
      await probe.locator('.state').filter({ hasText: 'Failed' }).waitFor();
      if (to === current) {
        const error = await probe.textContent('.load-error');
        assert.match(error, /Reconnect/);
        for (const path of missing) assert.ok(error.includes(path.split('?')[0].split('/').at(-1)), path);
      }
      assert.ok(downloads.every((path) => missing.includes(path)));
      downloads.length = 0;
      await offline(false);
      assert.deepEqual(downloads, []);
      await runProgram(probe);
      assert.deepEqual(downloads.sort(), missing.sort());
      downloads.length = 0;
      await offline(true);
      assert.ok((await probe.reload()).fromServiceWorker());
      await probe.waitForSelector('#run:enabled');
    }
    await runProgram(probe);
    assert.deepEqual(downloads, []);
    await probe.close();
    await offline(false);
  }
});

// Only the legacy registry can create an overlong name through Download.
const legacyRegistry = existsSync(join(previous, 'assets/package-manager.js'));
for (const mixed of legacyRegistry ? [false, true] : [false]) {
  test(`Packages: upgrade and roll back a ${mixed ? 'mixed legacy' : 'regular'} cache`, async (t) => {
    publish(previous);
    const page = await open(t, '#b=');
    const url = page.url().split('#')[0];
    const context = page.context();
    const legacy = 'x'.repeat(129);
    const names = mixed ? ['kit', legacy] : ['kit'];
    const registry = [];
    const files = new Map();
    const body = 'const value* = 42';
    for (const [name, repo] of [
      ['kit', 'kit'],
      [legacy, 'big'],
      ['other', 'other'],
    ]) {
      registry.push({ name, method: 'git', url: 'https://github.com/example/' + repo });
      const sha = 'a'.repeat(40);
      const path = repo + '.nim';
      files.set(
        `https://api.github.com/repos/example/${repo}/git/trees/HEAD?recursive=1`,
        JSON.stringify({ sha, tree: [{ type: 'blob', path, size: body.length }] }),
      );
      files.set(`https://raw.githubusercontent.com/example/${repo}/${sha}/${path}`, body);
    }
    files.set(
      'https://raw.githubusercontent.com/nim-lang/packages/master/packages.json',
      JSON.stringify(registry),
    );
    await context.route(/^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//, (route) => {
      const file = files.get(route.request().url());
      return route.fulfill({
        status: file ? 200 : 404,
        headers: { 'access-control-allow-origin': '*' },
        body: file ?? '',
      });
    });
    const row = (tab, name) =>
      tab.locator('#package-list .entry').filter({ has: tab.getByText(name, { exact: true }) });
    async function install(tab, name) {
      await row(tab, name).getByText('Download', { exact: true }).click();
      await row(tab, name).getByText('Remove', { exact: true }).waitFor();
      assert.match(await row(tab, name).textContent(), /Installed/);
    }
    await page.click('#packages');
    for (const name of names) await install(page, name);

    publish(current);
    const upgraded = await context.newPage();
    await upgraded.goto(url + '#b=&p=kit');
    await upgraded.waitForSelector('#run:enabled');
    assert.equal(await upgraded.textContent('#packages span'), '1');
    await upgraded.click('#packages');
    await install(upgraded, 'other');
    assert.equal(await row(upgraded, legacy).count(), 0);
    if (mixed) assert.match(await upgraded.textContent('#package-manager'), /older release/);

    publish(previous);
    const rollback = await context.newPage();
    await rollback.goto(url + '#b=&p=kit,other');
    await rollback.click('#packages');
    for (const name of [...names, 'other'])
      assert.match(await row(rollback, name).textContent(), /Installed/);
  });
}
