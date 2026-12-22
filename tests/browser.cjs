// Exercise the actual generated packages, not mocked compiler responses.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { resolve } = require('node:path');
const packages = require('../public/compilers/index.json');
const nim = packages.find(p => p.engine === 'Nim');
const nimony = packages.find(p => p.engine === 'Nimony');
let server, browser, url;

before(async () => {
  server = spawn('python3', ['-u', '-m', 'http.server', '0', '--bind', '127.0.0.1'], {
    cwd: resolve(__dirname, '../public'), stdio: ['ignore', 'pipe', 'ignore'],
  });
  const [message] = await once(server.stdout, 'data');
  url = 'http://127.0.0.1:' + message.toString().match(/port (\d+)/)[1] + '/';
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
});
after(async () => { server?.kill(); await browser?.close(); });

async function open(t, fragment = '') {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await page.context().close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(15000);
  await page.goto(url + fragment);
  await page.waitForSelector('#run:enabled');
  return page;
}

// A fresh worker for every invocation, including the second (invalid) source.
test('all compilers: imports, UTF-8 output, version, diagnostics', async t => {
  const page = await open(t);
  for (const pkg of packages) {
    const result = await page.evaluate(async id => {
      const { catalog } = await import('./assets/compilers.js');
      const compiler = (await catalog(() => {})).find(item => item.id === id);
      const valid = await compiler.start(`import std/strutils
when not declared(echo): import std/syncio
when declared(NimVersion): echo NimVersion
else: echo "Nimony"
echo "héllo".toUpperAscii()`);
      const invalid = await compiler.start('when not declared(echo): import std/syncio\nlet total = 123\necho totl');
      await compiler.remove();
      return { valid, invalid, error: compiler.error };
    }, pkg.id);
    const label = `${pkg.id}: ${JSON.stringify(result)}`;
    assert.equal(result.error, '', label);
    assert.equal(result.valid?.code, 0, label);
    const version = pkg.engine === 'Nim' ? pkg.version : 'Nimony';
    assert.equal(result.valid.output, `${version}\nHéLLO\n`, label);
    assert.equal(result.invalid?.code, 1, label);
    const issue = result.invalid.diagnostics.find(d => d.level === 'Error');
    assert.deepEqual([issue?.line, issue?.column], [3, 6], label);
    assert.match(issue.message, /totl/);
    console.log('OK', pkg.id);
  }
});

test('comparison, cache, diff and compiler-suggested replacement', { skip: !nim || !nimony }, async t => {
  const page = await open(t);
  const requests = () => page.evaluate(() => performance.getEntriesByType('resource')
    .filter(r => r.name.includes('/compilers/') && !r.name.endsWith('index.json')).length);
  assert.equal(await requests(), 0);
  assert.match(await page.innerText('#run'), /Download & run .* MB/);
  const run = async code => {
    await page.click('#run');
    await page.waitForFunction(code => Array.from(document.querySelectorAll('.state'))
      .every(el => el.textContent === `Exit ${code}`), code);
  };
  await run(0);
  assert.deepEqual(await page.locator('.output').allTextContents(), Array(2).fill('3 -> 14\n5 -> 55\n10 -> 385\n'));
  assert.equal(await requests(), Object.keys(nim.files).length + Object.keys(nimony.files).length);
  await page.reload();
  await page.waitForSelector('#run:enabled');
  await page.selectOption('#examples', 'version');
  await run(0);
  assert.equal(await requests(), 0);
  await page.click('#diff');
  assert.equal(await page.innerText('mark'), 'Nimony');
  await page.selectOption('#examples', 'typo');
  await run(1);
  await page.click('#diagnostic button');
  assert.match(await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getValue()), /echo total/);
  await run(0);
  assert.deepEqual(await page.locator('.output').allTextContents(), ['42\n', '42\n']);
});

test('cancelled downloads do not install a partial compiler', async t => {
  const page = await open(t);
  let release;
  const block = new Promise(resolve => { release = resolve; });
  await page.route(/\.wasm\?/, async route => { await block; await route.abort(); });
  await page.click('#manage');
  const row = page.locator('.entry').first();
  await row.getByText('Download', { exact: true }).click();
  await row.locator('progress:visible').waitFor();
  await row.getByText('Cancel').click();
  release();
  await row.getByText('Not downloaded', { exact: false }).waitFor();
  assert.equal(await page.evaluate(async () => (await (await caches.open('nimplay-compilers-v1')).keys()).length), 0);
});

test('mobile workspace, completion and editing a legacy link', async t => {
  const fragment = '#b=' + Buffer.from('echo "from link"').toString('base64url');
  const page = await open(t, fragment);
  for (const [width, height] of [[320, 568], [390, 844], [667, 375], [844, 390]]) {
    await page.setViewportSize({ width, height });
    const box = await page.locator('.CodeMirror').boundingBox();
    const run = await page.locator('#run').boundingBox();
    assert.ok(box.height > 200 && box.y + box.height <= height);
    assert.ok(run.y + run.height <= height && run.x + run.width <= width);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
    await page.click('nav [data-view=results]');
    await page.click('nav [data-view=editor]');
  }
  await page.locator('#editor').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('ec');
  await page.waitForSelector('#hints button');
  await page.keyboard.press('Tab');
  await page.keyboard.type(' 100');
  await page.click('#run');
  await page.waitForFunction(() => document.querySelector('#run span').textContent !== 'Stop' &&
    document.querySelector('.output').textContent !== '');
  await page.click('nav [data-view=editor]');
  assert.equal(await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getValue()), 'echo "from link"\necho 100');
});

test('Nimony: generic instantiation, generated WASM and semantic errors', { skip: !nimony }, async t => {
  const page = await open(t);
  const results = await page.evaluate(async () => {
    const { catalog } = await import('./assets/compilers.js');
    const compiler = (await catalog(() => {})).find(p => p.engine === 'Nimony');
    const stages = new Set();
    compiler.update = () => stages.add(compiler.stage);
    const sorted = await compiler.start(`import std/[syncio, algorithm]
var nums = @[8, 1, 2]
nums.sort()
echo nums[0]`);
    const accessed = await compiler.start(`import std/[syncio, tables]
var table = initTable[int, int]()
table[1] = 45
echo table[1]`);
    const unavailable = await compiler.start('import std/os');
    const missingImport = await compiler.start('echo "Hi!"');
    return { sorted, accessed, unavailable, missingImport, stages: [...stages] };
  });
  assert.equal(results.sorted?.code, 0, JSON.stringify(results));
  assert.equal(results.sorted.output, '1\n');
  assert.ok(['Checking', 'Compiling', 'Running'].every(s => results.stages.includes(s)));
  const error = results.accessed.diagnostics.find(d => d.level === 'Error');
  assert.equal(error?.line, 4, JSON.stringify(results));
  assert.match(error.message, /raises/);
  assert.match(results.unavailable.output, /Module unavailable/);
  assert.match(results.missingImport.diagnostics[0].message, /import std\/syncio/);
});
