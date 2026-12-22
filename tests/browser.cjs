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

async function waitForExit(page, code) {
  await page.waitForFunction(code => {
    const states = Array.from(document.querySelectorAll('.state'));
    return states.length && states.every(el => el.textContent === `Exit ${code}`);
  }, code);
}

async function run(page, code = 0) {
  await page.click('#run');
  await waitForExit(page, code);
}

function setSource(page, text) {
  return page.evaluate(text => document.querySelector('.CodeMirror').CodeMirror.setValue(text), text);
}

function source(page) {
  return page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getValue());
}

// A fresh worker for every invocation, including the second (invalid) source.
test('all compilers: imports, UTF-8 output, version, diagnostics', async t => {
  const page = await open(t);
  for (const pkg of packages) {
    const result = await page.evaluate(async id => {
      const { catalog } = await import('./assets/compilers.js');
      const compiler = (await catalog(() => {})).find(item => item.id === id);
      const valid = await compiler.start(`import std/strutils
when declared(NimVersion):
  import std/[json, sequtils, tables]
  {.warning: "demo".}
  echo NimVersion
  echo hostCPU, " ", defined(wasm32)
else:
  import std/syncio
  echo "Nimony"
echo "héllo".toUpperAscii()`);
      const invalid = await compiler.start('when not declared(echo): import std/syncio\nlet total = 123\necho totl');
      await compiler.remove();
      return { valid, invalid, error: compiler.error };
    }, pkg.id);
    const label = `${pkg.id}: ${JSON.stringify(result)}`;
    assert.equal(result.error, '', label);
    assert.equal(result.valid?.code, 0, label);
    const version = pkg.engine === 'Nim' ? `${pkg.version}\nwasm32 true` : 'Nimony';
    assert.equal(result.valid.output, `${version}\nHéLLO\n`, label);
    if (pkg.engine === 'Nim') {
      assert.equal(result.valid.stderr, '', label);
      const warnings = result.valid.diagnostics.filter(d => d.level === 'Warning' && d.message.includes('demo'));
      assert.equal(warnings.length, 1, label);
    }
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
  await run(page);
  assert.deepEqual(await page.locator('.output').allTextContents(), Array(2).fill('3 -> 14\n5 -> 55\n10 -> 385\n'));
  assert.equal(await requests(), Object.keys(nim.files).length + Object.keys(nimony.files).length);
  await page.reload();
  await page.waitForSelector('#run:enabled');
  await page.selectOption('#examples', 'version');
  await run(page);
  assert.equal(await requests(), 0);
  await page.click('#diff');
  assert.equal(await page.innerText('mark'), 'Nimony');
  await page.selectOption('#examples', 'typo');
  await run(page, 1);
  await page.click('#diagnostic button');
  assert.match(await source(page), /echo total/);
  await run(page);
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
  assert.equal(await source(page), 'echo "from link"\necho 100');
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
  assert.equal(results.unavailable.output, '');
  assert.match(results.unavailable.stderr, /Module unavailable/);
  assert.equal(results.missingImport.output, '');
  assert.match(results.missingImport.diagnostics[0].message, /import std\/syncio/);
});

test('Enter inserts a newline even with an active completion', async t => {
  const page = await open(t, '#b=');
  await page.click('#editor');
  await page.keyboard.type('var n: int');
  await page.waitForSelector('#hints button.active');
  await page.keyboard.press('Enter');
  assert.equal(await source(page), 'var n: int\n');
  assert.ok(await page.isHidden('#hints'));
});

test('same-tab share links update code and panes only after confirming edits', async t => {
  const page = await open(t);
  const id = (packages[1] || packages[0]).id;
  const first = '#b=ZWNobyAyNQ&v=' + id;
  await page.goto(url + first);
  await page.waitForFunction(() => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 25');
  assert.deepEqual(await page.locator('article select').evaluateAll(all => all.map(el => el.value)), [id]);
  await setSource(page, 'echo 26');
  const next = '#b=' + Buffer.from('echo "😀"').toString('base64url') + '&v=' + packages[0].id;
  page.once('dialog', dialog => dialog.dismiss());
  await page.goto(url + next);
  await page.waitForURL(url + first);
  assert.equal(await source(page), 'echo 26');
  assert.equal(await page.inputValue('article select'), id);
  page.once('dialog', dialog => dialog.accept());
  await page.goto(url + next);
  await page.waitForFunction(() => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo "😀"');
  assert.equal(await page.inputValue('article select'), packages[0].id);
  assert.equal(await page.innerText('.output'), '');
});

test('queued compilers cannot be installed separately during Run all',
  { skip: !nim || !nimony || packages.length < 3 }, async t => {
    const page = await open(t);
    // Hold the first two real downloads until the manager has opened.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route(/\.wasm\?/, async route => { await gate; await route.continue(); });
    await page.click('#compare');
    await page.click('#run');
    try {
      await page.locator('.state').filter({ hasText: 'Queued' }).waitFor();
      await page.click('#manage');
      const button = page.locator('.entry button').nth(2);
      assert.ok(await button.isDisabled());
      assert.equal(await button.textContent(), 'Queued');
      await page.click('#dismiss');
    } finally { release(); }
    await waitForExit(page, 0);
    assert.deepEqual(await page.locator('.output').allTextContents(), Array(3).fill('3 -> 14\n5 -> 55\n10 -> 385\n'));
  });

test('Diff ignores warnings, marks missing lines and compares long output', { skip: !nim || !nimony }, async t => {
  const page = await open(t);
  const compare = async body => {
    await setSource(page, `when not declared(echo): import std/syncio\n${body}`);
    await run(page);
  };
  await compare('when declared(NimVersion): {.warning: "demo".}\necho 1');
  await page.click('#diff');
  assert.equal((await page.innerText('.output')).match(/demo/g)?.length, 1);
  assert.equal(await page.locator('mark').count(), 0);
  await compare('when not declared(NimVersion): stderr.writeLine("log")\necho 1');
  assert.match(await page.locator('.output').last().innerText(), /log/);
  assert.equal(await page.locator('mark').count(), 0);
  await compare('echo "abc"\nwhen declared(NimVersion): echo "def"');
  const mark = page.locator('mark');
  assert.equal(await mark.innerText(), 'Missing line');
  assert.ok(await mark.isVisible());
  await compare('import std/strutils\necho "x".repeat(16384)\nwhen not declared(NimVersion): echo "extra"');
  assert.equal(await mark.innerText(), 'extra');
  await compare('import std/strutils\nwhen declared(NimVersion): echo "x\\n".repeat(4097)\nelse: echo 1');
  assert.match(await page.innerText('.diff-note'), /Diff unavailable/);
});

test('Nim runtime errors keep their stack trace after a warning', { skip: !nim }, async t => {
  const page = await open(t, '#v=' + nim.id);
  await setSource(page, '{.warning: "demo".}\nproc check() = doAssert false\ncheck()');
  await run(page, 1);
  const text = await page.innerText('.output');
  assert.equal(text.match(/demo/g)?.length, 1);
  assert.match(text, /stack trace:[\s\S]*main\.nim\(2, \d+\)\s+check/);
  assert.doesNotMatch(text, /\x1b|errno: 29/);
});

test('output limit counts UTF-8 bytes including newlines in both engines', async t => {
  const page = await open(t);
  for (const pkg of [nim, nimony].filter(Boolean)) {
    const results = await page.evaluate(async id => {
      const { catalog } = await import('./assets/compilers.js');
      const compiler = (await catalog(() => {})).find(p => p.id === id);
      const results = [];
      for (const expr of ['"x".repeat(262143)', '"x".repeat(262144)', '"é".repeat(135000)']) {
        const result = await compiler.start(`import std/strutils
when not declared(echo): import std/syncio
echo ${expr}`);
        if (!result) throw Error(compiler.error);
        results.push([result.code, result.output.length, result.stderr]);
      }
      return results;
    }, pkg.id);
    assert.deepEqual(results[0].slice(0, 2), [0, 256 * 1024], JSON.stringify(results));
    for (const [code, length, message] of results.slice(1)) {
      assert.equal(code, 1, pkg.id);
      assert.equal(length, 0, pkg.id);
      assert.equal(message, 'Output limit reached (256 KiB)\n', pkg.id);
    }
  }
});

test('stdout preserves NUL bytes and excludes Nimony stderr and compiler traces', async t => {
  const page = await open(t);
  const results = await page.evaluate(async () => {
    const { catalog } = await import('./assets/compilers.js');
    const compilers = await catalog(() => {});
    const results = {};
    for (const engine of ['Nim', 'Nimony']) {
      const compiler = compilers.find(c => c.engine === engine);
      if (!compiler) continue;
      results[engine] = await compiler.start(`when not declared(echo):
  import std/syncio
  stderr.writeLine("log")
echo "a\\0b"`);
      if (engine === 'Nimony') results.trace = await compiler.start('import std/syncio\necho unknownName');
    }
    return results;
  });
  for (const { engine } of [nim, nimony].filter(Boolean)) {
    assert.equal(results[engine]?.code, 0, JSON.stringify(results));
    assert.equal(results[engine].output, 'a\0b\n');
    assert.equal(results[engine].stderr, engine === 'Nimony' ? 'log\n' : '');
  }
  if (nimony) {
    assert.equal(results.trace.code, 1);
    assert.equal(results.trace.output, '');
    assert.match(results.trace.stderr, /Trace: instantiation from here/);
  }
});

test('cancelling Back and Forward keeps both share links, the draft and the history order', async t => {
  const first = url + '#b=ZWNobyAxMA', second = url + '#b=ZWNobyAyMA';
  const page = await open(t, '#b=ZWNobyAxMA');
  await page.goto(second);
  await page.waitForFunction(() => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 20');
  for (const [move, from, to, expected] of [
    ['goBack', second, first, 'echo 10'], ['goForward', first, second, 'echo 20'],
  ]) {
    await setSource(page, 'echo 21');
    page.once('dialog', dialog => dialog.dismiss());
    await page[move]();
    await page.waitForURL(from);
    assert.equal(await source(page), 'echo 21');
    page.once('dialog', dialog => dialog.accept());
    await page[move]();
    await page.waitForURL(to);
    await page.waitForFunction(value => document.querySelector('.CodeMirror').CodeMirror.getValue() === value, expected);
  }
});

test('a successful manager Retry clears a run download error without running again', async t => {
  const pkg = nim || nimony;
  const page = await open(t, '#v=' + pkg.id);
  await page.route(/\.wasm\?/, route => route.fulfill({ status: 503 }), { times: 1 });
  await page.click('#run');
  await page.locator('.output').filter({ hasText: 'HTTP 503' }).waitFor();
  await page.click('#manage');
  const row = page.locator('.entry').first();
  await row.getByText('Retry').click();
  await row.getByText('Remove').waitFor();
  assert.equal(await page.textContent('.state'), 'Downloaded');
  assert.equal(await page.textContent('.output'), '');
  await row.getByText('Remove').click();
  await row.getByText('Download', { exact: true }).waitFor();
  assert.match(await page.textContent('.state'), /Not downloaded/);
  assert.equal(await page.textContent('.output'), '');
});
