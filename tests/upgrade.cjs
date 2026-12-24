const { after } = require('node:test');
const { mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { tmpdir } = require('node:os');

if (!process.env.NIMPLAY_PREVIOUS_SITE) throw Error('Set NIMPLAY_PREVIOUS_SITE to the previous site build.');
const previous = resolve(process.env.NIMPLAY_PREVIOUS_SITE);
const current = resolve(__dirname, '..', process.env.NIMPLAY_SITE || 'dist');
const changed = !readFileSync(join(previous, 'sw.js')).equals(readFileSync(join(current, 'sw.js')));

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
const { test, assert, open, source, setSource } = require('./fixtures.cjs');

const pins = { greeting: 'a'.repeat(40) };
const pinned = '#b=&p=greeting&r=' + Buffer.from(JSON.stringify(pins)).toString('base64url');

async function share(page) {
  await page.click('#share');
  await page.getByText('Link copied', { exact: true }).waitFor();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const params = new URLSearchParams(link.hash.slice(1));
  assert.equal(params.get('p'), 'greeting');
  assert.deepEqual(JSON.parse(Buffer.from(params.get('r'), 'base64url')), pins);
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

test('Offline: upgrade and rollback preserve open tabs, drafts, saved projects and pinned links', async (t) => {
  let page = await open(t);
  const url = page.url();
  const context = page.context();
  await context.grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.click('#manage');
  await page.click('#offline');
  await page.getByRole('button', { name: 'Disable offline' }).waitFor();
  await page.click('#dismiss');
  const disconnect = (route) => route.abort('internetdisconnected');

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
    await context.route('**/*', disconnect);
    await context.setOffline(true);
    const sender = await context.newPage();
    await offlinePage(sender, url + pinned, from);
    await setSource(sender, project);
    await sender.click('#projects');
    await sender.fill('#project-name', name);
    await sender.click('#save-project');
    await sender.click('#close-projects');
    await setSource(sender, shared);
    const link = await share(sender);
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
    await share(recipient);
    await recipient.close();
    await context.unroute('**/*', disconnect);
    await context.setOffline(false);
  }
});
