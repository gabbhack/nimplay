const helpers = require('./fixtures.cjs');
const { test, assert, sharedProject } = helpers;
const { embed, current } = require('./sdk-fixtures.cjs');
require('./embed-blocks.cjs');
require('./exercise.cjs');

const block = '<pre><code class="language-nim"><span class="kw">echo</span> 42</code></pre>';
const host = 'nim-play-controls';
const button = (parent, name) => parent.getByRole('button', { name, exact: true });

// Time the browser's own event and result mutation, excluding Playwright's polling interval.
async function measure(t, scope, action, key) {
  const target = button(scope, action);
  await target.evaluate((button) => {
    const status = button.getRootNode().querySelector('[role=status]');
    button.addEventListener(
      'click',
      () => {
        const start = performance.now();
        window.latency = undefined;
        const observer = new MutationObserver(() => {
          if (!/Stopped|Exit code/.test(status.textContent)) return;
          window.latency = Math.round(performance.now() - start);
          observer.disconnect();
        });
        observer.observe(status, { childList: true });
      },
      { once: true, capture: true },
    );
  });
  if (key) await target.press(key);
  else await target.click();
  await status(scope, action === 'Run' ? /Finished.*Exit code 0/ : /Stopped/);
  const latency = await scope.getByRole('status').evaluate(() => window.latency);
  t.diagnostic('Loopback ' + action + ' to status ' + latency + ' ms');
}

test('Embed: one pinned script on a third-party article runs one ordinary fence on click', async (t) => {
  const { page, seen, workers, files, cdn, artifacts } = await embed(t, block);
  assert.equal(await page.textContent('pre'), 'echo 42');
  assert.equal(await page.locator(host).count(), 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].origin, cdn);
  assert.notEqual(cdn, artifacts);
  assert.deepEqual(await page.evaluate(() => window.access), []);
  assert.equal(workers.length, 0);
  const { size, gzipSize } = current.info.embed;
  t.diagnostic(
    'Chromium ' + helpers.browser.version() + ', Embed ' + size + ' B uncompressed, ' + gzipSize + ' B gzip',
  );
  await measure(t, page, 'Run');
  assert.equal(await page.textContent('[part=stdout]'), '42\n');
  assert.match(await page.textContent('[part=timing]'), /Compile .+ ms · Run .+ ms/);
  assert.equal(workers.length, 1);
  assert.equal(seen.length, 9);
  assert.ok(seen.slice(1).every(({ origin, url }) => origin === artifacts && files.has(url)));
  const bytes = current.info.artifacts
    .filter((a) => seen.some((req) => req.url.endsWith('/' + a.path)))
    .reduce((n, a) => n + a.size, 0);
  t.diagnostic('Cold compiler download ' + bytes + ' B in 8 requests without HTTP compression');
  await measure(t, page, 'Run');
  assert.equal(await page.textContent('[part=stdout]'), '42\n');
  assert.equal(seen.length, 9);
  await page.reload();
  await measure(t, page, 'Run');
  assert.equal(seen.length, 10);
  assert.ok(seen.at(-1).url.endsWith('nimplay-embed.min.js'));
});

for (const fault of ['corrupt', 'cors', '404'])
  test('Embed: script ' + fault + ' leaves the fallback untouched', async (t) => {
    const { page, seen, workers } = await embed(t, block, { fault, file: 'nimplay-embed.min.js' });
    assert.equal(await page.textContent('pre'), 'echo 42');
    assert.equal(await page.locator(host).count(), 0);
    assert.equal(seen.length, 1);
    assert.equal(workers.length, 0);
  });

test('Embed: disabled scripts or invalid artifact directory leave plain code and no owner', async (t) => {
  for (const options of [{ noScript: true }, { split: false, attrs: 'data-artifacts=""' }]) {
    const { page, seen } = await embed(t, block, options);
    assert.equal(await page.textContent('pre'), 'echo 42');
    assert.equal(await page.locator(host).count(), 0);
    assert.equal(await page.evaluate(() => Symbol.for('nimplay.embed.owner') in document), false);
    assert.ok(seen.length <= 1);
  }
});

test('Embed: one owner preserves the SDK global across duplicate scripts', async (t) => {
  const { page, workers } = await embed(t, block, {
    repeat: true,
    init: () => {
      window.NimPlay = Object.freeze({ owner: 'blog' });
    },
  });
  assert.equal(await page.locator(host).count(), 1);
  assert.deepEqual(await page.evaluate(() => window.NimPlay), { owner: 'blog' });
  assert.equal(
    await page.evaluate(
      () => Object.getOwnPropertyDescriptor(document, Symbol.for('nimplay.embed.owner'))?.enumerable,
    ),
    false,
  );
  assert.equal(workers.length, 0);
});

const status = (scope, pattern) =>
  scope.getByRole('status').filter({ hasText: pattern }).waitFor({ timeout: 45000 });
const input = (scope) => scope.getByRole('textbox', { name: 'Standard input' });
const editor = (scope) => scope.getByRole('textbox', { name: 'Source' });

test('Embed: 15 article fences, native keyboard controls and no compiler traffic until Run', async (t) => {
  const examples = [
    ['A first program', 'echo 42'],
    ['Addition', 'echo 21 + 21'],
    ['Strings', 'echo "Hello"'],
    ['Input', 'echo stdin.readLine()'],
    ['Constants', 'const x = 20\necho x'],
    ['Variables', 'var n = 1\ninc n\necho n'],
    ['Ranges', 'for i in 1..3:\n  echo i'],
    ['Conditions', 'if true:\n  echo "yes"'],
    ['Lists', 'echo @[1, 2, 3]'],
    ['Loops', 'for x in ["a", "b"]:\n  echo x'],
    ['Sets', 'echo 2 in {1, 2}'],
    ['Length', 'echo "Nim".len'],
    ['Characters', 'echo "Nim"[0]'],
    ['Procedures', 'proc square(x: int): int = x*x\necho square(3)'],
    ['Multiplication', 'echo 6 * 7'],
  ];
  const article = examples
    .map(
      ([title, code]) =>
        '<section><h2>' + title + '</h2><pre><code class="language-nim">' + code + '</code></pre></section>',
    )
    .join('');
  const { page, seen, workers } = await embed(t, '<article>' + article + '</article>', {
    init: () => {
      window.violations = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        window.violations.push(e.violatedDirective),
      );
    },
  });
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.setViewportSize({ width: 320, height: 680 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const controls = page.locator(host);
  assert.equal(await controls.count(), 15);
  assert.equal(await button(page, 'Run').count(), 15);
  assert.equal(await editor(page).count(), 0);
  assert.equal(page.frames().length, 1);
  const a = controls.first();
  assert.match(await a.evaluate((el) => el.shadowRoot.textContent), /\d+.*MB/);
  await button(a, 'Edit').press('Enter');
  assert.equal(await editor(a).inputValue(), 'echo 42');
  const source = 'echo "private-code-", stdin.readLine()';
  await editor(a).fill(source);
  await input(a).fill('<b>private-input</b>\n');
  await button(a, 'Copy').press('Space');
  await page.waitForFunction(async (value) => (await navigator.clipboard.readText()) === value, source);
  assert.equal(await page.locator('article pre').first().isVisible(), false);
  assert.equal(seen.length, 1);
  assert.equal(workers.length, 0);
  assert.deepEqual(await page.evaluate(() => window.access), []);
  await button(a, 'Reset').press('Enter');
  assert.equal(await editor(a).count(), 0);
  assert.equal(await input(a).inputValue(), '');
  assert.equal(await page.locator('article pre').first().isVisible(), true);
  assert.equal(await page.locator('article pre').first().textContent(), 'echo 42');
  const messages = [];
  page.on('console', (message) => messages.push(message.text()));
  await measure(t, a, 'Run', 'Enter');
  assert.equal(await a.locator('[part=stdout]').textContent(), '42\n');
  assert.equal(seen.length, 9);
  await measure(t, controls.last(), 'Run', 'Space');
  assert.equal(await controls.last().locator('[part=stdout]').textContent(), '42\n');
  await button(a, 'Edit').click();
  await editor(a).fill(source);
  await input(a).fill('<b>private-input</b>\n');
  await button(a, 'Run').press('Enter');
  await status(a, /Exit code 0/);
  assert.equal(await a.locator('[part=stdout]').textContent(), 'private-code-<b>private-input</b>\n');
  assert.equal(await a.locator('b').count(), 0);
  assert.equal(seen.length, 9);
  assert.equal(workers.length, 3);
  assert.deepEqual(await page.evaluate(() => window.violations), []);
  assert.deepEqual(
    await page.evaluate(async () => [
      Object.keys(localStorage),
      Object.keys(sessionStorage),
      await indexedDB.databases(),
    ]),
    [[], [], []],
  );
  assert.doesNotMatch(
    JSON.stringify([
      seen,
      messages,
      await page.evaluate(async () =>
        Promise.all(
          (await caches.keys()).map(async (key) => [
            key,
            (await (await caches.open(key)).keys()).map((r) => r.url),
          ]),
        ),
      ),
    ]),
    /private-code|private-input/,
  );
});

test('Embed: unrelated article updates do not rescan or encode highlighted examples', async (t) => {
  const fence = block.replace('42', '42 #'.padEnd(64 * 1024 - 'echo '.length, 'x'));
  const { page } = await embed(t, '<nav><time>0</time></nav><article>' + fence.repeat(15) + '</article>');
  assert.equal(await page.locator(host).count(), 15);
  const { unrelated, afterEdit } = await page.evaluate(async () => {
    let scans = 0,
      bytes = 0;
    const find = document.querySelectorAll;
    document.querySelectorAll = function (selector) {
      if (selector.includes('pre')) scans++;
      return find.call(this, selector);
    };
    const encode = TextEncoder.prototype.encode;
    TextEncoder.prototype.encode = function (source) {
      const data = encode.call(this, source);
      if (source.startsWith('echo ')) bytes += data.length;
      return data;
    };
    const frame = () => new Promise(requestAnimationFrame);
    const time = document.querySelector('time');
    time.firstChild.data = '1';
    await frame();
    time.textContent = '2';
    document.querySelector('nav').classList.add('active');
    document.body.classList.toggle('dark');
    document.body.insertAdjacentHTML('beforeend', '<aside><div>News</div></aside>');
    await frame();
    const unrelated = { scans, bytes };
    document.querySelector('code span').firstChild.data = 'echo 1 #';
    await frame();
    return { unrelated, afterEdit: bytes };
  });
  assert.deepEqual(unrelated, { scans: 0, bytes: 0 });
  assert.ok(afterEdit > unrelated.bytes);
});

test('Embed: wrapper markers, nested clones and ancestor exclusions update discovery', async (t) => {
  const { page } = await embed(
    t,
    '<main><div><div class="highlight"><pre><code>echo 1</code></pre></div></div></main>',
  );
  const controls = page.locator(host);
  assert.equal(await controls.count(), 0);
  await page.locator('main > div').evaluate((wrapper) => wrapper.classList.add('language-nim'));
  assert.equal(await controls.count(), 1);
  await page.locator('pre').evaluate((pre) => {
    const section = document.createElement('section');
    section.append(pre.cloneNode(true));
    pre.parentNode.append(section);
  });
  assert.equal(await controls.count(), 0);
  await page.locator('section').evaluate((section) => section.remove());
  assert.equal(await controls.count(), 1);
  await page.locator('main').evaluate((main) => (main.inert = true));
  assert.equal(await controls.count(), 0);
  await page.locator('main').evaluate((main) => (main.inert = false));
  assert.equal(await controls.count(), 1);
});

test('Embed: cancellation and SPA removal preserve shared transfers and verified memory', async (t) => {
  const { page, held, seen, workers } = await embed(t, '<article>' + block.repeat(2) + '</article>', {
    fault: 'hold',
    memory: 8,
    init: () => {
      caches.open = () => Promise.reject(Error('Denied'));
    },
  });
  const controls = page.locator(host);
  const a = controls.first(),
    b = controls.last();
  await button(a, 'Run').click();
  await button(b, 'Run').click();
  await status(a, /download/i);
  await status(b, /download/i);
  const release = await held;
  await measure(t, a, 'Stop');
  release();
  await status(b, /Exit code 0/);
  assert.equal(await b.locator('[part=stdout]').textContent(), '42\n');
  assert.equal(seen.length, 9);
  assert.equal(workers.length, 1);
  await button(a, 'Edit').click();
  await editor(a).fill('while true: discard');
  await button(a, 'Run').click();
  await status(a, /Running/i);
  const closed = page.workers().at(-1).waitForEvent('close');
  await page.evaluate(() => {
    window.article = document.querySelector('article');
    window.article.remove();
  });
  await closed;
  assert.equal(page.workers().length, 0);
  assert.deepEqual(
    await page.evaluate(() => [
      window.article.querySelectorAll('nim-play-controls').length,
      window.article.querySelector('pre').hidden,
    ]),
    [0, false],
  );
  await page.evaluate(() => document.body.append(window.article));
  await button(a, 'Run').click();
  await status(a, /Exit code 0/);
  assert.equal(await a.locator('[part=stdout]').textContent(), '42\n');
  assert.equal(seen.length, 9);
});

test('Embed: frozen run, stale diagnostics, Stop, retry and persisted pagehide', async (t) => {
  const { page, held, seen } = await embed(t, block, { fault: 'hold' });
  await button(page, 'Edit').click();
  await editor(page).fill('echo "😀", unknownName');
  await button(page, 'Run').click();
  const release = await held;
  await editor(page).fill('while true: discard');
  release();
  await status(page, /Previous input.*Compilation failed/i);
  assert.match(await page.textContent('[part=diagnostics]'), /unknownName/);
  assert.equal(await page.locator('[part=diagnostics] button').count(), 0);
  for (const stop of ['button', 'pagehide']) {
    await button(page, 'Run').click();
    await status(page, /Running/i);
    if (stop === 'button') await measure(t, page, 'Stop', 'Enter');
    else
      await page.evaluate(() => {
        for (const type of ['pagehide', 'pageshow'])
          window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }));
      });
    await status(page, /Stopped/);
  }
  await editor(page).fill('echo 13');
  await button(page, 'Run').click();
  await status(page, /Exit code 0/);
  assert.equal(await page.textContent('[part=stdout]'), '13\n');
  assert.equal(seen.length, 9);
});

test('Embed: warning links share the line index for this run', async (t) => {
  const warnings = 100;
  const source = '{.warning: "review".}\n'.repeat(warnings) + 'echo unknownName';
  const { page } = await embed(t, '<nim-play editable><pre>' + source + '</pre></nim-play>');
  await page.evaluate((source) => {
    const indexOf = String.prototype.indexOf;
    window.newlineSearches = 0;
    String.prototype.indexOf = function (needle, start) {
      if (needle === '\n' && String(this) === source) window.newlineSearches++;
      return indexOf.call(this, needle, start);
    };
  }, source);
  await button(page, 'Run').click();
  await status(page, /Compilation failed/);
  const links = page.locator('[part=diagnostics] button');
  assert.ok((await links.count()) >= warnings);
  const searches = await page.evaluate(() => window.newlineSearches);
  assert.ok(searches <= warnings + 2, searches + ' newline searches');
  await links.filter({ hasText: 'main.nim:101:6' }).first().click();
  assert.equal(await editor(page).evaluate((el) => el.selectionStart), source.indexOf('unknownName'));
});

test('Embed: byte columns select the current UTF-16 position, read-only errors stay plain', async (t) => {
  const source = 'echo "🎉", unknownName';
  const { page } = await embed(t, block + '<nim-play><pre>' + source + '</pre></nim-play>');
  const controls = page.locator(host);
  const a = controls.first(),
    b = controls.last();
  await button(a, 'Edit').click();
  await editor(a).fill('echo 1\n' + source);
  await button(a, 'Run').click();
  await status(a, /Compilation failed/);
  const location = a.locator('[part=diagnostics] button').filter({ hasText: 'main.nim:2:14' }).first();
  await location.press('Enter');
  const pos = ('echo 1\n' + source).indexOf('unknownName');
  assert.deepEqual(
    await editor(a).evaluate((el) => [el.matches(':focus'), el.selectionStart, el.selectionEnd]),
    [true, pos, pos],
  );
  await editor(a).fill('echo 43');
  assert.equal(await a.locator('[part=diagnostics] button').count(), 0);
  const bom = '\ufeffecho abcdefghijk';
  await editor(a).fill(bom);
  await button(a, 'Run').click();
  await status(a, /Compilation failed/);
  await a.locator('[part=diagnostics] button').filter({ hasText: 'main.nim:1:6' }).first().click();
  assert.equal(await editor(a).inputValue(), bom);
  assert.equal(await editor(a).evaluate((el) => el.selectionStart), 6);
  await button(b, 'Run').click();
  await status(b, /Compilation failed/);
  assert.match(await b.locator('[part=diagnostics]').textContent(), /unknownName/);
  assert.equal(await b.locator('[part=diagnostics] button').count(), 0);
  assert.equal(await button(b, 'Edit').count(), 0);
});

test('Embed: failures, nonzero exits, invalid bytes, traps and truncation remain distinguishable', async (t) => {
  const { page, seen } = await embed(t, block);
  await button(page, 'Edit').click();
  for (const [source, expected] of [
    ['stderr.write "<b>message</b>"\nquit(7)', /Failed.*Exit code 7/i],
    ['static: quit(0)', /Compilation failed/i],
    ['proc fail() {.importc: "__builtin_trap", nodecl.}\nfail()', /trap|unreachable/i],
    ['stdout.write char(255)', /Exit code 0/i],
    ['import std/strutils\necho "x".repeat(262144)', /truncated|limit/i],
  ]) {
    await editor(page).fill(source);
    await button(page, 'Run').click();
    await status(page, expected);
    if (source.startsWith('stderr')) {
      assert.equal(await page.textContent('[part=stderr]'), '<b>message</b>');
      assert.equal(await page.locator('[part=stderr] b').count(), 0);
    }
    if (source.startsWith('stdout')) assert.match(await page.textContent('[part=stdout]'), /\\xFF/);
  }
  assert.equal(seen.length, 9);
});

test('Embed: script version, component version and no fallback for missing versions', async (t) => {
  const versions = current.info.nimVersions,
    v = versions.at(-1);
  const source = '<pre><code class="language-nim">echo NimVersion</code></pre>';
  const { page, seen } = await embed(
    t,
    source +
      [versions[0], '99.99.99', '']
        .map((version) => '<nim-play version="' + version + '">' + source + '</nim-play>')
        .join(''),
    { attrs: 'data-version="' + v + '"', memory: 4 },
  );
  const controls = page.locator(host);
  for (const i of [2, 3]) {
    await status(controls.nth(i), /does not include/);
    assert.equal(await button(controls.nth(i), 'Run').count(), 0);
  }
  assert.equal(seen.length, 1);
  for (const [i, version] of [v, versions[0]].entries()) {
    const item = controls.nth(i);
    await button(item, 'Run').click();
    await status(item, /Exit code 0/);
    assert.equal(await item.locator('[part=stdout]').textContent(), version + '\n');
  }
  assert.equal(new Set(seen.map((req) => req.url)).size, seen.length);
});

test('Embed: repair after a failed integrity check requires another click', async (t) => {
  const { page, workers, policy, seen, open } = await embed(t, block, {
    fault: 'corrupt',
    httpCache: true,
    init: () => {
      caches.open = () => Promise.reject(Error('Denied'));
      window.loads = [];
      const request = window.fetch;
      window.fetch = (url, options) => {
        window.loads.push([new URL(url).pathname.split('/').pop(), options.cache]);
        return request(url, options);
      };
    },
  });
  await button(page, 'Edit').click();
  await editor(page).fill('echo 13');
  await button(page, 'Run').click();
  await status(page, /integrity/i);
  assert.equal(workers.length, 0);
  assert.equal(await editor(page).inputValue(), 'echo 13');
  const count = () => seen.filter(({ url }) => url.endsWith('/nim.js')).length;
  assert.equal(count(), 1);
  policy.fault = '';
  await button(page, 'Run').click();
  await status(page, /Exit code 0/);
  assert.equal(count(), 2);
  assert.equal(await page.textContent('[part=stdout]'), '13\n');
  const loads = await page.evaluate(() => window.loads);
  assert.deepEqual(
    loads.filter(([, mode]) => mode !== 'default'),
    [['nim.js', 'reload']],
  );
  const before = seen.length;
  await open();
  await button(page, 'Run').click();
  await status(page, /Exit code 0/);
  assert.equal(await page.textContent('[part=stdout]'), '42\n');
  const fresh = await page.evaluate(() => window.loads);
  assert.equal(fresh.length, 8);
  assert.ok(fresh.every(([, mode]) => mode === 'default'));
  // Large WASM files can exceed Chromium's per-entry HTTP cache budget.
  assert.equal(count(), 2);
  assert.ok(seen[before].url.endsWith('nimplay-embed.min.js'));
  t.diagnostic(
    'HTTP cache with Cache Storage denied, fetched ' +
      seen
        .slice(before + 1)
        .map((req) => req.url.split('/').pop())
        .join(', '),
  );
});

test('Embed: blocked WASM, Web Crypto or workers fail visibly', async (t) => {
  const { page, workers, seen, policy, open } = await embed(t, block, { noWasm: true });
  await button(page, 'Run').click();
  await status(page, /requires.*WebAssembly/);
  policy.noWasm = false;
  await open();
  await page.evaluate(() => Object.defineProperty(window, 'crypto', { value: undefined }));
  await button(page, 'Run').click();
  await status(page, /requires.*Web Crypto/);
  assert.equal(seen.length, 2);
  assert.equal(workers.length, 0);
  policy.noBlob = true;
  await open();
  await button(page, 'Run').click();
  await status(page, /worker.*failed|cannot start/i);
  assert.equal(await page.textContent('pre'), 'echo 42');
  assert.equal(await button(page, 'Run').isVisible(), true);
});

test('Embed: prefixed mirror uses relative artifacts and copies the exact canonical tag', async (t) => {
  const { page, mirror, policy, seen, cdn } = await embed(t, '', {
    mirror: true,
    split: false,
    prefix: '/docs/mirror/',
  });
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.goto(mirror);
  const script = page.locator('script[src="./nimplay-embed.min.js"]');
  assert.equal(await script.getAttribute('integrity'), policy.tag.info.integrity);
  assert.equal(await script.getAttribute('data-artifacts'), null);
  assert.equal(await page.textContent('#snippet'), policy.tag.snippet);
  await page.click('#copy');
  await page.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), policy.tag.snippet);
  const explicit = page.locator('nim-play');
  assert.equal(await input(explicit).inputValue(), 'World\n');
  await button(explicit, 'Run').click();
  await status(explicit, /Exit code 0/);
  assert.equal(await explicit.locator('[part=stdout]').textContent(), 'Hello, World!\n');
  assert.equal(
    seen.filter(({ url, origin }) => origin === cdn && url.startsWith('/docs/mirror/artifacts/sha256/'))
      .length,
    8,
  );
});

test('Embed: Open passes only edited Unicode source and pinned version to the real editor', async (t) => {
  const { page, seen, policy } = await embed(t, block, { namedImage: true });
  assert.equal(await page.evaluate(() => document.currentScript instanceof HTMLImageElement), true);
  const base = policy.tag.info.playgroundBase;
  const source = 'echo "👋 Привет"\necho stdin.readLine()\n';
  const requests = [];
  // Only serve the signed destination, using the local release under its real path prefix.
  await page.context().route(base + '**', async (route) => {
    const url = route.request().url();
    const relative = url.slice(base.length);
    requests.push(relative);
    const response = await fetch(helpers.url + relative);
    return route.fulfill({
      status: response.status,
      contentType: response.headers.get('content-type'),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await button(page, 'Edit').click();
  await editor(page).fill(source);
  await input(page).fill('private-input\n');
  await button(page, 'Run').click();
  await status(page, /Exit code 0/);
  assert.equal(requests.length, 0);
  assert.equal(seen.length, 9);
  const opened = page.context().waitForEvent('page');
  await button(page, 'Open in NimPlay').click();
  const tab = await opened;
  await tab.waitForSelector('#run:enabled');
  assert.deepEqual(await tab.evaluate(() => [window.opener, document.referrer]), [null, '']);
  const version = policy.tag.info.defaultVersion;
  assert.equal(tab.url(), base + '#b=' + Buffer.from(source).toString('base64url') + '&v=' + version);
  const project = await sharedProject(tab.url());
  assert.equal(project.files.get('main.nim'), source);
  assert.equal(project.selected[0].id, version);
  assert.equal(await helpers.source(tab), source);
  assert.deepEqual(
    requests.filter((path) => path.startsWith('compilers/')),
    ['compilers/index.json'],
  );
  assert.doesNotMatch(JSON.stringify(requests), /private-input/);
});
