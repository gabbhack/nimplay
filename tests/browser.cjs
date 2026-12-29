const { readFile } = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createHash } = require('node:crypto');
const helpers = require('./fixtures.cjs');

// Each full-catalog sweep takes about as long as a shard of the remaining tests.
if (process.env.NIMPLAY_TEST_SHARD !== undefined) {
  const [shard, count] = process.env.NIMPLAY_TEST_SHARD.split('/').map(Number);
  helpers.assert.match(process.env.NIMPLAY_TEST_SHARD, /^\d+\/\d+$/);
  helpers.assert.ok(count >= 3 && shard >= 1 && shard <= count);
  const register = helpers.test;
  let next = 0;
  helpers.test = (name, ...args) => {
    const owner = name.startsWith('all compilers:')
      ? 1
      : name.startsWith('all Linux compilers:')
        ? 2
        : 3 + (next++ % (count - 2));
    if (owner === shard) return register(name, ...args);
  };
}

const {
  root,
  sharedProject,
  test,
  assert,
  open,
  run,
  waitForExit,
  source,
  setSource,
  addFile,
  fileTab,
  nim,
  nimony,
  packages,
} = helpers;

test('Release: distribute the project and bundled frontend licenses', async () => {
  assert.equal(await readFile(resolve(root, 'LICENSE'), 'utf8'), await readFile('LICENSE', 'utf8'));
  const notices = await readFile(resolve(root, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  const license = await readFile('node_modules/svelte/LICENSE.md', 'utf8');
  assert.ok(notices.includes(license.trim()), 'Svelte license');
  const nim = await readFile('web/share-v1.LICENSE.txt', 'utf8');
  assert.ok(notices.includes(nim.trim()), 'Nim share dictionary license');
});

test('Release: hash the final editor and archive assets and preserve their notices', async () => {
  const script = await readFile(resolve(root, 'sw.js'), 'utf8');
  const files = JSON.parse(script.split('const files = ')[1].split(';')[0]);
  for (const [file, hash] of Object.entries(files)) {
    const bytes = await readFile(resolve(root, file));
    assert.equal('sha256-' + createHash('sha256').update(bytes).digest('base64'), hash, file);
  }
  for (const file of [
    'codemirror/lib/codemirror.js',
    'codemirror/lib/codemirror.css',
    'codemirror/mode/nim/nim.js',
    'compilers/fflate.js',
  ]) {
    const source = await readFile(
      file === 'compilers/fflate.js' ? 'node_modules/fflate/esm/browser.js' : resolve('public', file),
      'utf8',
    );
    const copy = await readFile(resolve(root, file), 'utf8');
    assert.ok(files[file] && copy.length < source.length, file);
    if (file.endsWith('/codemirror.js')) assert.ok(copy.startsWith(source.split('\n', 2).join('\n')));
  }
  assert.deepEqual(
    await readFile(resolve(root, 'compilers/LICENSE-fflate')),
    await readFile('node_modules/fflate/LICENSE'),
  );
});

async function assertWorkspacePreload(page) {
  const { hints, requests, workspace } = await page.evaluate(() => {
    const workspace = new URL(window.workspace, location.href).href;
    return {
      workspace,
      hints: Array.from(document.querySelectorAll('link[rel=modulepreload]'), (link) => link.href),
      requests: performance
        .getEntriesByType('resource')
        .map((entry) => entry.name)
        .filter((name) => /\/workspace-[^/]+\.js$/.test(new URL(name).pathname)),
    };
  });
  assert.deepEqual(hints, [workspace]);
  assert.deepEqual(requests, [workspace]);
}

test('Release: preload one workspace at root and below a path prefix', async (t) => {
  const page = await open(t);
  await assertWorkspacePreload(page);
  await installFirst(page);
  const rootFiles = await cachedFiles(page);
  const base = page.url();
  const prefix = base + 'compilers/nimplay/';
  await page.route(base + '**', async (route) => {
    const url = route.request().url();
    if (!url.startsWith(prefix)) return route.abort();
    await route.fulfill({ response: await route.fetch({ url: base + url.slice(prefix.length) }) });
  });
  await page.goto(prefix + '?embed=1&theme=light#b=ZWNobyA0Mg&v=' + (nim || nimony).id);
  await page.waitForSelector('#run:enabled', { timeout: 5000 });
  await assertWorkspacePreload(page);
  assert.equal(await source(page), 'echo 42');
  if (nim) {
    await run(page);
    assert.equal(await page.textContent('.output'), '42\n');
  }
  const files = await cachedFiles(page);
  assert.deepEqual(
    files.filter((url) => !url.startsWith(prefix)),
    rootFiles,
  );
  await page.unroute(base + '**');
  await page.goto(base);
  await page.waitForSelector('#run:enabled');
  assert.deepEqual(await cachedFiles(page), files);
});

test('Release: cannot enter input before the workspace can track edits', async (t) => {
  const page = await open(t);
  const gate = Promise.withResolvers();
  await page.route('**/assets/workspace-*.js', async (route) => {
    await gate.promise;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: 'commit' });
    await page.waitForSelector('#input');
    assert.ok(await page.isDisabled('#input'));
  } finally {
    gate.resolve();
  }
  await page.waitForSelector('#run:enabled');
  assert.ok(await page.isEnabled('#input'));
});

test('Release: a missing playground bundle leaves visible reload guidance', async (t) => {
  const page = await open(t);
  const fallback = page.getByText(/Loading NimPlay.*reload/i);
  await page.route('**/assets/index-*.js', (route) => route.fulfill({ status: 404 }), { times: 1 });
  await page.reload({ waitUntil: 'networkidle' });
  assert.ok(await fallback.isVisible());
  await page.reload();
  await page.waitForSelector('#run:enabled');
  assert.ok(await fallback.isHidden());
});

for (const [failure, response] of [
  ['missing workspace chunk', { status: 404 }],
  ['workspace connection reset', null],
  [
    'workspace startup error',
    { contentType: 'text/javascript', body: 'export function start(){throw Error()}' },
  ],
]) {
  test(`Release: a ${failure} shows reload guidance`, async (t) => {
    const page = await open(t);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.route('**/assets/workspace-*.js', (route) =>
      response ? route.fulfill(response) : route.abort('connectionreset'),
    );
    await page.reload({ waitUntil: 'networkidle' });
    assert.ok(await page.getByText(/Could not load the workspace.*Reload/).isVisible());
    assert.ok(await page.isDisabled('#run'));
  });
}

test('Release: run without Map.groupBy or Promise.withResolvers', async (t) => {
  if (!nim) return t.skip('requires Nim');
  const page = await open(t, '#b=ZWNobyA0Mg&v=' + nim.id);
  await page.addInitScript(() => {
    delete Map.groupBy;
    delete Promise.withResolvers;
  });
  await page.reload();
  await page.waitForSelector('#run:enabled', { timeout: 5000 });
  await run(page);
  assert.equal(await page.textContent('.output'), '42\n');
});

// A fresh worker for every invocation, including the second (invalid) source.
async function checkCompilers(t, linux) {
  const page = await open(t);
  for (const pkg of packages) {
    if (linux && !pkg.linux) continue;
    const result = await page.evaluate(
      async ({ id, linux }) => {
        const { catalog } = await import(window.workspace);
        const compiler = (await catalog(() => {})).find((item) => item.id === id);
        const valid = await compiler.start(
          `import std/strutils
when declared(NimVersion):
  import std/[json, sequtils, tables], lib/bridge
  static:
    doAssert defined(gcArc) and not defined(gcOrc)
    when NimMajor >= 2:
      doAssert compileOption("mm", "arc") and not compileOption("mm", "orc")
    else:
      doAssert compileOption("gc", "arc") and not compileOption("gc", "orc")
  doAssert bridge.answer(40) == 42
  {.warning: "demo".}
  echo NimVersion
  echo hostCPU, " ", defined(wasm32)
  when defined(nimscript) or not defined(c): {.error: "C backend required".}
  proc absC(x: cint): cint {.importc: "abs", header: "<stdlib.h>".}
  var x = -17.cint
  let p = addr x
  echo absC(p[])
  type Resource = object
    id: int
  proc \`=destroy\`(r: var Resource) = echo "destroy ", r.id
  proc local() =
    var r = Resource(id: 2)
    echo "use ", r.id
  var resource = Resource(id: 1)
  echo "use ", resource.id
  local()
else:
  import std/syncio
  echo "Nimony"
echo "héllo".toUpperAscii()`,
          'run',
          '',
          {
            linux,
            modules: [
              [
                'lib/bridge.nim',
                'import helper, pkg/extra\nproc answer*(x: int): int = x + value + extraValue',
              ],
              ['helper.nim', 'const value* = 1'],
              ['extra.nim', 'const extraValue* = 100'],
            ],
            // An ordinary nested import must pick the project helper, while
            // pkg/extra must ignore the project's extra.nim.
            packages: [
              {
                name: 'extra',
                files: [
                  { path: 'extra.nim', data: new Blob(['const extraValue* = 1']) },
                  { path: 'helper.nim', data: new Blob(['const value* = 100']) },
                ],
              },
            ],
          },
        );
        const invalid = await compiler.start(
          'when not declared(echo): import std/syncio\nlet total = 123\necho totl',
          'run',
          '',
          { linux },
        );
        await compiler.remove();
        return { valid, invalid, error: compiler.error };
      },
      { id: pkg.id, linux },
    );
    const label = `${pkg.id}: ${JSON.stringify(result)}`;
    assert.equal(result.error, '', label);
    assert.equal(result.valid?.code, 0, label);
    const expected =
      pkg.engine === 'Nim'
        ? `${pkg.version}\n${linux ? 'arm64 false' : 'wasm32 true'}\n17\nuse 1\nuse 2\ndestroy 2\nHéLLO\ndestroy 1\n`
        : 'Nimony\nHéLLO\n';
    assert.equal(result.valid.output, expected, label);
    if (pkg.engine === 'Nim') {
      assert.equal(result.valid.stderr, '', label);
      const warnings = result.valid.diagnostics.filter(
        (d) => d.level === 'Warning' && d.message.includes('demo'),
      );
      assert.equal(warnings.length, 1, label);
    }
    assert.equal(result.invalid?.code, 1, label);
    const issue = result.invalid.diagnostics.find((d) => d.level === 'Error');
    assert.deepEqual([issue?.line, issue?.column], [3, 6], label);
    assert.match(issue.message, /totl/);
    console.log('OK', pkg.id);
  }
}

test('all compilers: imports, UTF-8 output, version, diagnostics', (t) => checkCompilers(t));
if (packages.some((p) => p.linux)) {
  test('all Linux compilers: imports, UTF-8 output, version, diagnostics', (t) =>
    checkCompilers(t, { mode: 'single', display: false, audio: false }));
}

test('generate the main module with every advertised backend without running it', async (t) => {
  const page = await open(t);
  const seen = new Set();
  for (const pkg of packages) {
    const series = pkg.revision ? pkg.id : pkg.id.slice(0, pkg.id.lastIndexOf('.'));
    const formats =
      pkg.engine === 'Nimony'
        ? ['c', 'cpp', 'llvm', 'nif', 'js']
        : pkg.version.startsWith('2.4.') || pkg.id === 'devel'
          ? ['c', 'cpp', 'nif', 'js']
          : ['c', 'cpp', 'js'];
    const tools = pkg.engine === 'Nimony' ? ['check'] : ['check', 'macro', 'arc', 'ast', 'typed'];
    assert.deepEqual(pkg.formats, [...formats, ...tools], pkg.id);
    if (seen.has(series)) continue;
    seen.add(series);
    const generated = await page.evaluate(
      async ({ id, formats }) => {
        const { catalog } = await import(window.workspace);
        const compiler = (await catalog(() => {})).find((item) => item.id === id);
        const stages = new Set();
        compiler.update = () => stages.add(compiler.stage);
        const results = {};
        for (const format of formats) {
          results[format] = await compiler.start(
            `when not declared(echo): import std/syncio
import projectmodule
when declared(NimVersion):
  {.warning: "demo".}
  import std/compilesettings
  static: doAssert moduleValue == 42
  const target = querySetting(SingleValueSetting.backend)
  const filename = querySetting(SingleValueSetting.outFile)
  static: echo "built ", target, " ", filename
proc artifactValue(n: int): int = n + 1
echo artifactValue(moduleValue - 1)`,
            format,
            '-d:withProject',
            {
              modules: [['projectmodule.nim', 'when defined(withProject):\n  const moduleValue* = 42']],
            },
          );
          if (compiler.error) throw Error(compiler.error);
        }
        const invalid = await compiler.start('let x = unknownName', 'c');
        return { results, invalid, stages: [...stages] };
      },
      { id: pkg.id, formats },
    );
    const { results, invalid, stages } = generated;
    assert.ok(!stages.includes('Running'), pkg.id);
    for (const format of formats) {
      const { code, output, stderr, diagnostics } = results[format];
      assert.equal(code, 0, `${pkg.id} ${format}: ${stderr} ${JSON.stringify(diagnostics)}`);
      assert.match(output, /artifactValue/);
      assert.equal(results[format].format, format);
      const filename = format === 'js' ? 'main.js' : 'main';
      assert.equal(
        stderr,
        pkg.engine === 'Nim' ? `built ${format} ${filename}\n` : '',
        `${pkg.id} ${format}`,
      );
      if (pkg.engine === 'Nim') assert.match(diagnostics[0].message, /demo/);
    }
    assert.match(results.c.output, /#define NIM_INTBITS 32/);
    assert.match(results.cpp.output, /#define NIM_INTBITS 32/);
    assert.ok(results.cpp.output !== results.c.output);
    assert.match(results.js.output, /function \w*artifactValue/);
    if (results.nif) assert.match(results.nif.output, /^\(\.nif\d+\)[\s\S]*main\.nim/);
    if (results.llvm) assert.match(results.llvm.output, /define i32 @artifactValue/);
    assert.equal(invalid.code, 1);
    assert.equal(invalid.output, '');
    assert.match(invalid.diagnostics[0].message, /unknownName/);
  }
});

test(
  'generation bypasses the cached run-only worker and rejects incompatible replies',
  { skip: !nim || !nimony },
  async (t) => {
    const page = await open(t, `#v=${nim.id},${nimony.id}&f=c,js`);
    const workers = [];
    page.on('worker', (worker) => workers.push(new URL(worker.url())));
    await setSource(page, 'when not declared(echo): import std/syncio\necho 42');
    await run(page);
    assert.equal(workers.length, 2);
    assert.ok(workers.every((url) => url.searchParams.has('v') || /\/worker-[\w-]+\.js$/.test(url.pathname)));
    const files = await page.locator('.result code').allTextContents();
    assert.match(files[0], /#define NIM_INTBITS/);
    assert.match(files[1], /function /);

    // Even a stale script served at the *new* URL must not receive runnable
    // input in the legacy fields, or have its untyped reply accepted.
    await page.route(/\/worker(?:-[\w-]+)?\.js(?:\?|$)/, (route) =>
      route.fulfill({
        contentType: 'text/javascript',
        body: `onmessage = ({ data: { source, files, job } }) => {
        if (source !== undefined || files !== undefined || job !== undefined) throw Error('Legacy worker received a program');
        postMessage({ format: 'c', code: 0, output: '42', stderr: '', diagnostics: [] });
      }`,
      }),
    );
    await page.click('#run');
    await page.waitForFunction(() =>
      [...document.querySelectorAll('.state')].every((el) => el.textContent === 'Failed'),
    );
    for (const text of await page.locator('.output').allTextContents())
      assert.match(text, /^Incompatible compiler worker/);
    assert.equal(await page.locator('.copy:enabled').count(), 0);
  },
);

const nifCompilers = [nim, nimony].filter((pkg) => pkg?.formats.includes('nif'));
test(
  'NIF downloads preserve raw literals and byte offsets independently of the preview',
  { skip: !nifCompilers.length },
  async (t) => {
    const page = await open(t, `#v=${nifCompilers.map((pkg) => pkg.id)}&f=${nifCompilers.map(() => 'nif')}`);
    await setSource(
      page,
      String.raw`when not declared(echo): import std/syncio
var ch = '\xFF'
echo ch, "\xFE"`,
    );
    await run(page);
    for (const [i, pkg] of nifCompilers.entries()) {
      const pane = page.locator('article').nth(i);
      assert.match(await pane.locator('.nif-file').textContent(), /escaped bytes/);
      const preview = await pane.locator('code').textContent();
      assert.match(preview, /\\xFF[\s\S]*\\xFE/);
      assert.ok(!preview.includes('\uFFFD'));
      assert.ok(await pane.locator('.copy').isDisabled());
      const saved = page.waitForEvent('download');
      await pane.getByRole('button', { name: 'Download NIF' }).click();
      const bytes = await readFile(await (await saved).path());
      assert.ok(bytes.includes(0xff) && bytes.includes(0xfe));
      assert.ok(!bytes.includes('\uFFFD'));
      if (pkg === nimony) {
        const offset = bytes.toString('latin1').match(/\(\.indexat (\d+)/)[1];
        assert.equal(bytes.indexOf('(.index@'), Number(offset));
      }
    }
  },
);

test('compile-time quit(0) cannot report success without a generated file', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id);
  await setSource(page, 'static: quit(0)\necho 42');
  for (const format of nim.formats.filter((f) => ['c', 'cpp', 'js', 'nif'].includes(f))) {
    await page.selectOption('.format', format);
    await run(page, 1);
    assert.match(await page.textContent('.output'), /exited without generating a file/);
    assert.equal(await page.locator('.result code').count(), 0);
    assert.ok(await page.isDisabled('.copy'));
    assert.ok(await page.isDisabled('#diff'));
  }
  await page.selectOption('.format', 'run');
  await setSource(page, 'echo 42\nquit(0)');
  await run(page);
  assert.match(await page.textContent('.output'), /42\n$/);
});

test('output format follows the pane, share link, copy and diff', { skip: !nim || !nimony }, async (t) => {
  const page = await open(t);
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  const formats = page.locator('.format');
  assert.deepEqual(await formats.evaluateAll((all) => all.map((el) => el.value)), ['run', 'run']);
  await formats.first().selectOption('c');
  await formats.last().selectOption('llvm');
  await setSource(
    page,
    `when not declared(echo): import std/syncio
when declared(NimVersion): {.warning: "demo".}
echo 42`,
  );
  await run(page);
  assert.ok(await page.isDisabled('#diff'));
  assert.match(await page.locator('.result code').last().textContent(), /LLVM IR/);
  const first = page.locator('.result code').first();
  await first.locator('.cm-keyword').filter({ hasText: '#define' }).first().waitFor();
  await page.locator('.result code').last().locator('.cm-type').first().waitFor();
  await page.locator('.copy').first().click();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.getByText('C copied', { exact: true }).waitFor();
  assert.equal(await clipboard(), await first.textContent());
  assert.match(await page.locator('.issue').first().textContent(), /demo/);
  await page.click('#share');
  await page.getByText('Link copied', { exact: true }).waitFor();
  const link = await clipboard();
  await formats.last().selectOption('c');
  await page.locator('.result').last().locator('code').waitFor({ state: 'detached' });
  await page.locator('.single').last().click();
  await waitForExit(page, 0);
  await page.click('#diff');
  await page.waitForSelector('mark .cm-keyword');
  // The second pane now differs from both its initial format and the shared project.
  page.once('dialog', (dialog) => dialog.accept());
  await page.goto(link);
  await page.waitForFunction(() => document.querySelectorAll('.format')[1]?.value === 'llvm');
  assert.equal(await formats.first().inputValue(), 'c');
  assert.equal(await page.locator('.result code').count(), 0);
  await page.locator('.close').first().click();
  await page.selectOption('.compiler', nim.id);
  assert.equal(await formats.first().inputValue(), 'llvm');
  assert.ok(await page.isDisabled('.format [value=llvm]'));
});

test('changing compiler cannot turn generation into execution', { skip: !nim || !nimony }, async (t) => {
  const page = await open(t, `#b=ZWNobyA0Mg&v=${nimony.id}&f=llvm`);
  const requests = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (path.includes('/compilers/') && !['/compilers/index.json', '/compilers/fflate.js'].includes(path))
      requests.push(path);
  });
  const formats = page.locator('.format');
  const compilers = page.locator('.compiler');
  await compilers.first().selectOption(nim.id);
  await page.keyboard.press('Control+Enter');
  assert.equal(await formats.first().inputValue(), 'llvm');
  assert.match(await page.textContent('.load-error'), /cannot generate llvm/);
  assert.ok(await page.isDisabled('.single'));
  assert.ok(await page.isDisabled('#run'));
  await page.click('.duplicate');
  await compilers.last().selectOption(nimony.id);
  assert.ok(await page.locator('.single').last().isEnabled());
  assert.ok(await page.isDisabled('#run'));
  await page.keyboard.press('Control+Enter');

  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.click('#share');
  await page.getByText('Link copied', { exact: true }).waitFor();
  const url = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const shared = await sharedProject(url);
  assert.deepEqual(
    shared.selected.map((p) => p.id),
    [nim.id, nimony.id],
  );
  assert.deepEqual(
    shared.selected.map((p) => p.format),
    ['llvm', 'llvm'],
  );
  await page.click('#projects');
  await page.reload();
  await page.waitForSelector('.single:disabled');
  assert.deepEqual(await formats.evaluateAll((list) => list.map((el) => el.value)), ['llvm', 'llvm']);
  assert.deepEqual(requests, []);
  await formats.first().selectOption('js');
  await compilers.first().selectOption(nimony.id);
  assert.equal(await formats.first().inputValue(), 'js');
  assert.ok(await page.isEnabled('#run'));
});

test(
  'generated code: highlight visible blocks without changing the file',
  { skip: !nim || !nimony },
  async (t) => {
    const page = await open(t, `#v=${nim.id},${nimony.id}&f=js,nif`);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await run(page);
    const js = page.locator('.result code').first();
    const nif = page.locator('.result code').last();
    await nif.locator('.cm-keyword').filter({ hasText: 'stmts' }).first().waitFor();
    await nif.locator('.cm-def').filter({ hasText: 'sumSquares' }).first().waitFor();
    const file = await js.textContent();
    const header = js.locator('.cm-comment').filter({ hasText: 'Generated by' });
    await header.waitFor();
    const call = js.locator('.cm-def').filter({ hasText: 'sumSquares' }).first();
    assert.equal(await call.count(), 0);
    await page
      .locator('.output')
      .first()
      .evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
    await call.waitFor();
    await header.waitFor({ state: 'detached' });
    assert.equal(await js.textContent(), file);
    await page.locator('.copy').first().click();
    await page.getByText('JS copied', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), file);

    await page.locator('.format').first().selectOption('cpp');
    await page.locator('.single').first().click();
    await waitForExit(page, 0);
    const cpp = page.locator('.result code').first();
    await cpp.locator('.cm-keyword').first().waitFor();
    if (nim.version.startsWith('2.4.')) {
      assert.match(
        (await cpp.locator('.cm-comment').allTextContents()).join(''),
        /Command for C compiler:\n.*\*\//,
      );
    }
  },
);

test('scrolling highlighted code preserves both ends of a selection', { skip: !nim }, async (t) => {
  const page = await open(t, `#v=${nim.id}&f=js`);
  await run(page);
  const js = page.locator('.result code');
  const file = await js.textContent();
  const keyword = js.locator('.cm-keyword').filter({ hasText: /^var$/ }).first();
  const blocks = js.locator(':scope > span');
  const lastToken = blocks.last().locator('span').first();
  const selected = () => page.evaluate(() => getSelection().toString());

  await keyword.dblclick();
  assert.equal(await selected(), 'var');
  await page.locator('.output').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await lastToken.waitFor();
  await page.locator('.output').evaluate((el) => {
    el.scrollTop = 0;
  });
  await lastToken.waitFor({ state: 'detached' });
  assert.equal(await selected(), 'var');

  // Extend into still-plain text, then scroll both ends across the paint boundary.
  await blocks.last().evaluate((block) => {
    getSelection().extend(block.firstChild, block.firstChild.length - 1);
    block.scrollIntoView({ block: 'start' });
  });
  await blocks.nth(-2).locator('span').first().waitFor();
  assert.equal(await selected(), file.slice(file.indexOf('var framePtr'), -1));
  await page.evaluate(() => getSelection().removeAllRanges());
  await lastToken.waitFor();
  await blocks.first().locator('span').first().waitFor({ state: 'detached' });
});

test('oversized generated files are rejected instead of truncated', { skip: !nim }, async (t) => {
  const page = await open(t, `#v=${nim.id}&f=js`);
  await setSource(page, 'import std/strutils\nconst payload = "x".repeat(2097153)\necho payload');
  await run(page, 1);
  assert.equal(await page.textContent('.output'), 'Generated code exceeds 2 MiB\n');
});

test('comparison, cache, diff and compiler-suggested replacement', { skip: !nim || !nimony }, async (t) => {
  const page = await open(t);
  const requests = () =>
    page.evaluate(
      () =>
        performance
          .getEntriesByType('resource')
          .filter((r) => r.name.includes('/compilers/') && !r.name.endsWith('index.json')).length,
    );
  assert.equal(await requests(), 0);
  assert.match(await page.innerText('#run'), /Download & run .* MB/);
  await run(page);
  assert.deepEqual(
    await page.locator('.output').allTextContents(),
    Array(2).fill('3 -> 14\n5 -> 55\n10 -> 385\n'),
  );
  assert.equal(await requests(), runFiles(nim).length + runFiles(nimony).length);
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

test('examples: engine-specific programs temporarily narrow the comparison', async (t) => {
  const page = await open(t);
  const ids = () => page.locator('.compiler').evaluateAll((all) => all.map((el) => el.value));
  const initial = await ids();
  for (const [engine, pkg, cases] of [
    [
      'Nimony',
      nimony,
      [
        ['expressions', /\(2 \+ 5\) \* 6 = 42/],
        ['errors', /\? -> ValueError/],
        ['overflow', /10\^10 overflowed to/],
        ['itinerary', /3\. Summit/],
      ],
    ],
    [
      'Nim',
      nim,
      [
        ['json', /Total moons: 3/],
        ['wasm', /After: {2}\[-11, -4, 0, 3, 5, 42\]/],
      ],
    ],
  ]) {
    assert.equal(await page.isDisabled(`#examples [data-engine="${engine}"]`), !pkg);
    if (!pkg) continue;
    for (const [key, output] of cases) {
      await page.selectOption('#examples', key);
      assert.deepEqual(await ids(), [pkg.id]);
      await run(page);
      assert.match(await page.textContent('.output'), output, key);
    }
  }
  for (const [key, output] of [
    ['distance', /kitten -> sitting: 3/],
    ['mandelbrot', /@@@/],
  ]) {
    await page.selectOption('#examples', key);
    assert.deepEqual(await ids(), initial);
    await run(page);
    for (const text of await page.locator('.output').allTextContents()) assert.match(text, output, key);
  }
});

for (const [from, to, example] of [
  [nimony, nim, 'json'],
  [nim, nimony, 'expressions'],
]) {
  test(
    `examples: switching engines for ${example} keeps projects and links reopenable`,
    { skip: !from || !to },
    async (t) => {
      const page = await open(t, '#v=' + from.id);
      await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
      await page.selectOption('#examples', example);
      const text = await source(page);
      await page.click('#projects');
      await page.fill('#project-name', example);
      await page.click('#save-project');
      await page.getByRole('button', { name: 'Open ' + example }).click();
      assert.ok(await page.isHidden('#project-manager'), await page.textContent('#project-status'));
      assert.equal(await page.inputValue('.compiler'), to.id);
      assert.equal(await page.inputValue('.runtime'), 'wasi');
      await page.click('#share');
      await page.getByText('Link copied', { exact: true }).waitFor();
      const link = await page.evaluate(() => navigator.clipboard.readText());
      const recipient = await open(t, new URL(link).hash);
      assert.equal(await source(recipient), text);
      assert.equal(await recipient.inputValue('.compiler'), to.id);
      assert.equal(await recipient.inputValue('.runtime'), 'wasi');
    },
  );
}

test(
  'examples: return to a single older Nim pane after trying Nimony',
  { skip: !nim || !nimony },
  async (t) => {
    const oldest = packages.filter((p) => p.engine === 'Nim' && !p.revision).at(-1) || nim;
    const page = await open(t, `#v=${oldest.id}&f=c`);
    await page.selectOption('#examples', 'expressions');
    assert.equal(await page.inputValue('.compiler'), nimony.id);
    assert.equal(await page.inputValue('.format'), 'run');
    await page.selectOption('#examples', 'wasm');
    assert.equal(await page.inputValue('.compiler'), oldest.id);
    assert.equal(await page.inputValue('.format'), 'c');
    await page.selectOption('.format', 'run');
    await run(page);
    assert.match(await page.textContent('.output'), /After: {2}\[-11, -4, 0, 3, 5, 42\]/);
    await page.selectOption('#examples', 'squares');
    assert.equal(await page.inputValue('.format'), 'run');
  },
);

test(
  'examples: WASI temporarily switches JS to Run without losing the original format',
  { skip: !nim },
  async (t) => {
    const page = await open(t, `#v=${nim.id}&f=js`);
    assert.equal(await page.inputValue('.format'), 'js');
    await page.selectOption('#examples', 'wasm');
    assert.equal(await page.inputValue('.format'), 'run');
    await run(page);
    assert.match(await page.textContent('.output'), /After: {2}\[-11, -4, 0, 3, 5, 42\]/);
    await page.selectOption('#examples', 'json');
    assert.equal(await page.inputValue('.format'), 'js');
    await page.selectOption('#examples', 'wasm');
    await page.selectOption('#examples', 'squares');
    assert.equal(await page.inputValue('.format'), 'js');
  },
);

test('flags: validate edits, run a configurable example and share flags alongside formats', async (t) => {
  const page = await open(t);
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
  await page.selectOption('#examples', 'automaton');
  await page.click('#flags');
  for (const invalid of [
    '--passC:-O3',
    '--opt:turbo',
    '-d:danger=false',
    '-d:d_anger=false',
    '--define:R_eLeAse:0',
    '-d:x=' + 'a'.repeat(512),
  ]) {
    await page.fill('#compiler-flags', invalid);
    await page.click('#apply-flags');
    assert.ok(await page.isVisible('#flag-error'));
  }
  await page.click('#presets [data-flags="-d:release"]');
  assert.equal(await page.inputValue('#compiler-flags'), '-d:release');
  const flags = '-d:release --opt:none -d:rule=90';
  await page.fill('#compiler-flags', flags);
  await page.keyboard.press('Enter');
  await run(page);
  for (const text of await page.locator('.output').allTextContents()) assert.match(text, /^Rule 90\n/);
  await page.click('#flags');
  await page.click('#presets [data-flags=""]');
  await page.click('#cancel-flags');
  assert.equal(await page.getAttribute('#flags', 'title'), flags);
  await page.locator('.format').first().selectOption('c');
  await page.click('#share');
  await page.getByText('Link copied', { exact: true }).waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const shared = await sharedProject(link);
  assert.equal(shared.flags, flags);
  assert.equal(shared.selected[0].format, 'c');
  await page.goto(link);
  await page.waitForFunction(() => !document.querySelector('.output').textContent);
  await page.click('#flags');
  assert.equal(await page.inputValue('#compiler-flags'), flags);
  await page.click('#presets [data-flags=""]');
  await page.click('#apply-flags');
  await page.locator('.format').first().selectOption('run');
  await run(page);
  assert.match(await page.textContent('.output'), /^Rule 30\n/);
  await page.click('#flags');
  await page.click('#presets [data-flags="-d:danger"]');
  await page.click('#apply-flags');
  await page.locator('.state').first().filter({ hasText: 'Outdated' }).waitFor();
  await page.goto(helpers.url + '#b=&flags=--out:other');
  await page.waitForURL(link);
  assert.equal(await page.getAttribute('#flags', 'title'), '-d:danger');
  assert.match(await source(page), /const rule/);
});

test('flags: shared line breaks remain separators when reopening and applying flags', async (t) => {
  const page = await open(t, '#flags=-d:pilot=Alice%0A-d:release%0D%0A%09--opt:size');
  const expected = '-d:pilot=Alice -d:release --opt:size';
  await page.click('#flags');
  assert.equal(await page.inputValue('#compiler-flags'), expected);
  await page.click('#apply-flags');
  assert.ok(await page.isHidden('#flag-settings'));
  assert.equal(await page.getAttribute('#flags', 'title'), expected);
});

test('flags: quick keeps Nim checks off unless explicitly overridden', { skip: !nim }, async (t) => {
  const page = await open(t, `#v=${nim.id}&flags=-d:quick`);
  await setSource(
    page,
    `echo compileOption("boundChecks"), " ", compileOption("overflowChecks"), " ", compileOption("assertions")`,
  );
  await run(page);
  assert.equal(await page.textContent('.output'), 'false false false\n');
  await page.click('#flags');
  await page.fill('#compiler-flags', '-d:quick --boundChecks:on');
  await page.click('#apply-flags');
  await run(page);
  assert.equal(await page.textContent('.output'), 'true false false\n');
});

test('flags: Nimony still checks bounds with quick defined', { skip: !nimony }, async (t) => {
  const page = await open(t, `#v=${nimony.id}&flags=-d:quick`);
  await setSource(
    page,
    `import std/syncio
var items = [10, 20]
var index = 2
echo items[index]`,
  );
  await run(page, 1);
  assert.match(await page.textContent('.output'), /index out of bounds/);
});

test(
  'flags: Nim switches reach the compiler and Clang, including later overrides',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    // Check Clang's own macros, not just what Nim reports via compileOption.
    const results = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((c) => c.engine === 'Nim');
      const results = [];
      for (const flags of [
        '-d:release',
        '--opt:size --checks:off',
        '-d:danger --opt:none --boundChecks:on',
      ]) {
        // A store through a differently typed pointer must invalidate a[] even at -O3 and -Os.
        const result = await compiler.start(
          `proc store(a: ptr uint32, b: ptr float32): uint32 {.noinline.} =
  a[] = 1
  b[] = 0.0'f32
  result = a[]

var x: uint32
echo store(addr x, cast[ptr float32](addr x)), " ", x
{.emit: """
int optimization(void) {
#if defined(__OPTIMIZE_SIZE__)
  return 2;
#elif defined(__OPTIMIZE__)
  return 1;
#else
  return 0;
#endif
}
""".}
proc optimization(): cint {.importc, nodecl.}
echo optimization(), " ", compileOption("opt", "speed"), " ", compileOption("opt", "size")
echo defined(release), " ", defined(danger), " ", compileOption("boundChecks"), " ", compileOption("overflowChecks")`,
          'run',
          flags,
        );
        results.push(compiler.error || (result.code ? result : result.output));
      }
      return results;
    });
    assert.deepEqual(results, [
      '0 0\n1 true false\ntrue false true true\n',
      '0 0\n2 false true\nfalse false false false\n',
      '0 0\n0 false false\ntrue true true false\n',
    ]);
  },
);

test('flags: normalize Danger like Nim but imply release only on Nim', async (t) => {
  const page = await open(t, '#flags=-d:d_AnGeR');
  await page.selectOption('#examples', 'flags');
  await run(page);
  const panes = await page.locator('article').all();
  for (const pane of panes) {
    const id = await pane.locator('.compiler').inputValue();
    const engine = packages.find((p) => p.id === id).engine;
    const output = await pane.locator('.output').textContent();
    assert.match(output, /danger: true/);
    if (engine === 'Nim') {
      assert.match(output, /release: true/);
      assert.match(output, /Optimize for speed: true/);
      assert.match(output, /Bounds checks: false/);
    } else {
      assert.match(output, /release: false/);
    }
  }
});

test('flags: optimize Nimony and apply defines to generated code on both engines', async (t) => {
  const page = await open(t);
  await page.selectOption('#examples', 'flags');
  const results = await page.evaluate(
    async (example) => {
      const { catalog } = await import(window.workspace);
      const compilers = await catalog(() => {});
      const results = [];
      for (const engine of ['Nim', 'Nimony']) {
        const compiler = compilers.find((c) => c.engine === engine);
        if (!compiler) continue;
        const stages = new Set();
        compiler.update = () => stages.add(compiler.stage);
        const flags = '-d:r_eleasE --define:pilot=Ada';
        const source =
          example +
          `
when not defined(release) or pilot != "Ada":
  {.error: "missing compiler flags".}`;
        const result = await compiler.start(source, 'c', flags);
        if (compiler.error || result.code) throw Error(compiler.error || JSON.stringify(result));
        results.push({ engine, optimized: stages.has('Optimizing') });
      }
      return results;
    },
    await source(page),
  );
  for (const { engine, optimized } of results) assert.equal(optimized, engine === 'Nimony');
});

test('a single job locks its compiler before the next animation frame', async (t) => {
  const page = await open(t, '#v=' + packages[0].id);
  const locked = await page.evaluate(async () => {
    document.querySelector('.single').click();
    await Promise.resolve();
    return document.querySelector('.compiler').disabled && document.querySelector('.format').disabled;
  });
  assert.ok(locked);
  await page.click('.single');
  await page.waitForSelector('.compiler:enabled');
});

test('reopening the compiler manager before its close event keeps the inventory', async (t) => {
  const page = await open(t);
  await page.click('#manage');
  const count = await page.locator('#inventory .entry').count();
  assert.ok(count);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        document.querySelector('#compilers').addEventListener('close', () => resolve(), { once: true });
        document.querySelector('#dismiss').click();
        document.querySelector('#manage').click();
      }),
  );
  assert.ok(await page.isVisible('#compilers'));
  assert.equal(await page.locator('#inventory .entry').count(), count);
});

test('closed compiler inventory ignores editor changes and shows the latest progress on reopen', async (t) => {
  const page = await open(t);
  const changes = await page.evaluate(async () => {
    let count = 0;
    const observer = new MutationObserver((records) => (count += records.length));
    observer.observe(document.querySelector('#inventory'), {
      childList: true,
      attributes: true,
      subtree: true,
    });
    const cm = document.querySelector('.CodeMirror').CodeMirror;
    cm.replaceRange('x', { line: 0, ch: 0 }, { line: 0, ch: 1 });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    observer.disconnect();
    return count;
  });
  assert.equal(changes, 0);
  let release;
  const block = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(/\.wasm\?/, async (route) => {
    await block;
    await route.abort();
  });
  const row = page.locator('#inventory .entry').first();
  try {
    await page.locator('.single').first().click();
    await page.locator('article progress:visible').first().waitFor();
    await page.click('#manage');
    assert.equal(await row.locator('button').first().textContent(), 'In use');
    assert.ok(await row.locator('progress').isVisible());
    await page.click('#dismiss');
    await page.click('#run');
    await page.locator('article progress:visible').first().waitFor({ state: 'hidden' });
    await page.click('#manage');
    assert.equal(await row.locator('button').first().textContent(), 'Download');
    assert.ok(await row.locator('progress').isHidden());
  } finally {
    release();
  }
});

test('cancelled downloads do not install a partial compiler', async (t) => {
  const page = await open(t);
  let release;
  const block = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(/\.wasm\?/, async (route) => {
    await block;
    await route.abort();
  });
  await page.click('#manage');
  const row = page.locator('.entry').first();
  await row.getByText('Download', { exact: true }).click();
  await row.locator('progress:visible').waitFor();
  await row.getByText('Cancel').click();
  release();
  await row.getByText('Not downloaded', { exact: false }).waitFor();
  assert.equal(
    await page.evaluate(async () => (await (await caches.open('nimplay-compilers-v1')).keys()).length),
    0,
  );
});

const mb = (bytes) => (bytes / 1e6).toFixed(1) + ' MB';
const runFiles = (pkg) =>
  Object.keys(pkg.files)
    .filter((name) => name !== 'stdlib.json')
    .sort();
const compilerFiles = (page) =>
  page.evaluate(async () => {
    const cache = await caches.open('nimplay-compilers-v1');
    return (await cache.keys()).map((req) => new URL(req.url).pathname.split('/').pop()).sort();
  });

// UI assets and the worker also have versioned URLs. Count only package files.
function trackPackageDownloads(page) {
  const requested = [];
  page.on('request', (req) => {
    const { pathname } = new URL(req.url());
    if (pathname.includes('/compilers/') && !pathname.endsWith('/index.json')) {
      requested.push(pathname.split('/').pop());
    }
  });
  return requested;
}

async function evictFile(page, name) {
  const removed = await page.evaluate(async (name) => {
    const cache = await caches.open('nimplay-compilers-v1');
    const key = (await cache.keys()).find((req) => new URL(req.url).pathname.endsWith('/' + name));
    return cache.delete(key);
  }, name);
  assert.ok(removed, name);
}

// Keep the cache key and size intact: only a content check can detect this.
async function corruptFile(page, file) {
  await page.evaluate(async (name) => {
    const cache = await caches.open('nimplay-compilers-v1');
    const key = (await cache.keys()).find((req) => new URL(req.url).pathname.endsWith('/' + name));
    const bytes = new Uint8Array(await (await cache.match(key)).arrayBuffer());
    bytes[0] ^= 1;
    await cache.put(key, new Response(bytes));
  }, file);
}

test('partial compilers are counted, removable and resumed only from verified files', async (t) => {
  const pkg = packages[0];
  const page = await open(t, '#v=' + pkg.id);
  await installFirst(page);
  const names = Object.keys(pkg.files);
  const wasm = names.find((name) => name.endsWith('.wasm'));
  const size = names.reduce((sum, name) => sum + pkg.files[name].size, 0);
  await evictFile(page, wasm);
  await page.reload();
  await page.waitForSelector('#run:enabled');
  assert.equal(await page.textContent('#run span'), `Download & run · ${mb(pkg.files[wasm].size)}`);
  await page.click('#manage');
  const row = page.locator('#inventory .entry').first();
  assert.match(await row.locator('span').innerText(), /Partial/);
  assert.ok((await page.textContent('dialog footer')).startsWith(mb(size - pkg.files[wasm].size)));
  // Even a same-length cached file with a valid-looking key must pass SHA-256.
  const js = names.find((name) => name.endsWith('.js'));
  await corruptFile(page, js);
  const requested = trackPackageDownloads(page);
  await row.getByText('Download', { exact: true }).click();
  await row.getByText('Downloaded', { exact: false }).waitFor();
  assert.deepEqual(requested.sort(), [js, wasm].sort());
  assert.ok((await page.textContent('dialog footer')).startsWith(mb(size)));
  await page.click('#dismiss');
  await run(page);
  await evictFile(page, wasm);
  await page.click('#manage');
  await row.getByText(/Partial/).waitFor();
  await row.getByText('Remove').click();
  await row.getByText(/Not downloaded/).waitFor();
  assert.deepEqual(await compilerFiles(page), []);
  assert.match(await page.textContent('dialog footer'), /^0\.0 MB cached/);
});

for (const [interruption, rejectLookup] of [
  ['cancel', false],
  ['quota', false],
  ['cancel', true],
  ['quota', true],
]) {
  const scenario = interruption + (rejectLookup ? ' after rejected lookup' : '');
  test(`interrupted cache repair (${scenario}) never publishes a damaged compiler`, async (t) => {
    const pkg = packages[0];
    const page = await open(t, '#v=' + pkg.id);
    const result = await page.evaluate(
      async ({ interruption, rejectLookup }) => {
        const { catalog, refreshCache } = await import(window.workspace);
        const [compiler] = await catalog(() => {});
        await compiler.install();
        const cache = await caches.open('nimplay-compilers-v1');
        const js = compiler.files.find((f) => f.name.endsWith('.js'));
        const wasm = compiler.files.find((f) => f.name.endsWith('.wasm'));
        await cache.delete(js.url);
        const bytes = new Uint8Array(await (await cache.match(wasm.url)).arrayBuffer());
        bytes[0] ^= 1;
        await cache.put(wasm.url, new Response(bytes));
        await refreshCache([compiler]);

        // Resolve the missing JS lookup before rejecting the existing WASM
        // lookup. Completion order must not decide which entry is written first.
        const match = Cache.prototype.match;
        if (rejectLookup) {
          let release;
          const jsRead = new Promise((resolve) => {
            release = resolve;
          });
          Cache.prototype.match = async function (url) {
            if (url === wasm.url) {
              await jsRead;
              throw new DOMException('Unreadable', 'InvalidStateError');
            }
            const response = await match.call(this, url);
            if (url === js.url) release();
            return response;
          };
        }
        // Interrupt after one successful write, whichever component is first.
        const put = Cache.prototype.put;
        let writes = 0;
        Cache.prototype.put = async function (...args) {
          if (writes) throw new DOMException('Full', 'QuotaExceededError');
          await put.apply(this, args);
          writes++;
          if (interruption === 'cancel') compiler.request.abort();
        };
        try {
          await compiler.install();
        } finally {
          Cache.prototype.match = match;
          Cache.prototype.put = put;
        }
        const [reopened] = await catalog(() => {});
        return { writes, status: compiler.status, complete: reopened.complete };
      },
      { interruption, rejectLookup },
    );
    assert.equal(result.writes, 1);
    assert.equal(result.complete, false);
    assert.match(result.status, interruption === 'cancel' ? /Partial/ : /This tab only/);
    await page.reload();
    await run(page);
    assert.deepEqual(await compilerFiles(page), Object.keys(pkg.files).sort());
  });
}

test('an unreadable cached response downloads only the affected component', async (t) => {
  const pkg = packages[0];
  const page = await open(t, '#v=' + pkg.id);
  await run(page);
  const wasm = Object.keys(pkg.files).find((name) => name.endsWith('.wasm'));
  const requested = trackPackageDownloads(page);
  const result = await page.evaluate(async (name) => {
    const { catalog } = await import(window.workspace);
    const [compiler] = await catalog(() => {});
    const match = Cache.prototype.match;
    Cache.prototype.match = async function (url) {
      if (!new URL(url).pathname.endsWith('/' + name)) return match.call(this, url);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(Error('Unreadable response'));
          },
        }),
      );
    };
    return compiler.start('when not declared(echo): import std/syncio\necho 123');
  }, wasm);
  assert.deepEqual(requested, [wasm]);
  assert.equal(result?.output, '123\n');
});

test('cache access lost after startup falls back to one download and in-memory runs', async (t) => {
  const pkg = packages[0];
  const page = await open(t, '#v=' + pkg.id);
  const requested = trackPackageDownloads(page);
  const result = await page.evaluate(async () => {
    const { catalog } = await import(window.workspace);
    const [compiler] = await catalog(() => {});
    const unavailable = async () => {
      throw new DOMException('Unavailable', 'InvalidStateError');
    };
    Cache.prototype.match = Cache.prototype.put = Cache.prototype.keys = unavailable;
    const source = 'when not declared(echo): import std/syncio\necho 123';
    const first = await compiler.start(source);
    const second = await compiler.start(source);
    return { status: compiler.status, outputs: [first?.output, second?.output] };
  });
  const status = pkg.files['stdlib.json']
    ? 'Partial · This tab only · Library index missing'
    : 'This tab only';
  assert.deepEqual(result, { status, outputs: ['123\n', '123\n'] });
  assert.deepEqual(requested.sort(), runFiles(pkg));
});

test('Remove releases a tab-only compiler after storage access is lost', async (t) => {
  const page = await open(t, '#v=' + packages[0].id);
  await page.evaluate(() => {
    const unavailable = async () => {
      throw new DOMException('Unavailable', 'InvalidStateError');
    };
    for (const op of ['match', 'keys', 'put', 'delete']) Cache.prototype[op] = unavailable;
  });
  await page.click('#manage');
  const row = page.locator('#inventory .entry').first();
  await row.getByText('Download', { exact: true }).click();
  await row.getByText(/This tab only/).waitFor();
  await row.getByRole('button', { name: 'Remove' }).click();
  await row.getByText(/Not downloaded/).waitFor();
  assert.match(await page.textContent('#run span'), /Download & run/);
});

async function failPartialRemoval(t, pkg = packages[0], file) {
  file ??= Object.keys(pkg.files).find((name) => name.endsWith('.wasm'));
  const page = await open(t, '#v=' + pkg.id);
  await run(page);
  await page.evaluate((name) => {
    const remove = Cache.prototype.delete;
    Cache.prototype.delete = async function (url) {
      if (new URL(url).pathname.endsWith('/' + name)) {
        Cache.prototype.delete = remove;
        throw new DOMException('Unavailable', 'InvalidStateError');
      }
      return remove.call(this, url);
    };
  }, file);
  await page.click('#manage');
  const row = page.locator('#inventory .entry').first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await row.getByText(/Could not remove/).waitFor();
  assert.deepEqual(await compilerFiles(page), [file]);
  assert.ok((await page.textContent('dialog footer')).startsWith(mb(pkg.files[file].size)));
  return { page, row };
}

test('Retry removal reports a denied cache lock without deleting any files', async (t) => {
  const page = await open(t, '#v=' + packages[0].id);
  const row = await installFirst(page);
  const before = await cachedFiles(page);
  await page.click('#manage');
  await denyNextCompilerLock(page);
  await row.getByText('Remove', { exact: true }).click();
  await row.getByText('Storage access denied').waitFor();
  assert.deepEqual(await cachedFiles(page), before);
  await row.getByText('Retry removal', { exact: true }).click();
  await row.getByText(/^Not downloaded/).waitFor();
  assert.deepEqual(await cachedFiles(page), []);
});

test('Retry removal clears the remaining cache entry without downloading anything', async (t) => {
  const { page, row } = await failPartialRemoval(t);
  assert.deepEqual(await row.locator('button').allTextContents(), ['Download', 'Retry removal']);
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await row.getByRole('button', { name: 'Retry removal', exact: true }).click();
  await row.getByText(/Not downloaded/).waitFor();
  assert.deepEqual(await compilerFiles(page), []);
  assert.deepEqual(requests, []);
});

test('Retry removal also covers a failed deletion of the last shared SDK file', { skip: !nim }, async (t) => {
  const { page, row } = await failPartialRemoval(
    t,
    packages.filter((p) => p.engine === 'Nim').at(-1),
    'wasi.js',
  );
  await row.getByRole('button', { name: 'Retry removal' }).click();
  await row.getByText(/Not downloaded/).waitFor();
  assert.deepEqual(await compilerFiles(page), []);
});

test('removing the remaining file in another tab clears the original removal error', async (t) => {
  const { page, row } = await failPartialRemoval(t);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForSelector('#run:enabled');
  await other.click('#manage');
  await other.locator('#inventory .entry').first().getByRole('button', { name: 'Remove' }).click();
  await page
    .locator('dialog footer')
    .filter({ hasText: /^0\.0 MB cached/ })
    .waitFor();
  assert.match(await row.locator('span').textContent(), /Not downloaded/);
  assert.deepEqual(await row.locator('button').allTextContents(), ['Download']);
  assert.equal(await page.textContent('.load-error'), '');
  assert.match(await page.textContent('.state'), /Not downloaded/);
});

test('explicit removal in another tab retires a failed frontend repair, not the pane error', async (t) => {
  const pkg = packages[0];
  const page = await open(t, '#v=' + pkg.id);
  const row = await installFirst(page);
  const file = Object.keys(pkg.files).find((name) => name.endsWith('.wasm'));
  await evictFile(page, file);
  await page.route(`**/${file}?*`, (route) => route.fulfill({ status: 503 }));
  await page.click('#run');
  const error = page.locator('.load-error');
  await error.getByText(`${file}: HTTP 503`).waitFor();
  await page.click('#manage');
  await row.getByText('Retry', { exact: true }).waitFor();

  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForSelector('#run:enabled');
  await other.click('#manage');
  await other.locator('#inventory .entry').first().getByText('Remove', { exact: true }).click();
  await page
    .locator('dialog footer')
    .filter({ hasText: /^0\.0 MB cached/ })
    .waitFor();
  assert.match(await row.innerText(), /Not downloaded/);
  assert.deepEqual(await row.locator('button').allTextContents(), ['Download']);
  assert.equal(await error.textContent(), `${file}: HTTP 503`);
});

test('cancelling a cache write cannot undo a concurrent install in another tab', async (t) => {
  const pkg = packages[0];
  const page = await open(t, '#v=' + pkg.id);
  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.waitForSelector('#run:enabled');
  await page.evaluate(() => {
    const put = Cache.prototype.put;
    Cache.prototype.put = async function (...args) {
      await put.apply(this, args);
      await new Promise((resolve) => {
        window.release = resolve;
      });
    };
  });
  await page.click('#manage');
  const row = page.locator('#inventory .entry').first();
  await row.getByText('Download', { exact: true }).click();
  await page.waitForFunction(() => !!window.release);
  // The competing tab must wait for the in-flight write and rollback, not
  // observe an intermediate partial installation as a finished package.
  await other.click('#run');
  await other.waitForFunction(async () =>
    (await navigator.locks.query()).pending.some((lock) => lock.name === 'nimplay-compilers-v1'),
  );
  await row.getByText('Cancel').click();
  await page.evaluate(() => window.release());
  await waitForExit(other, 0);
  await row.getByText('Remove').waitFor();
  assert.deepEqual(await compilerFiles(page), runFiles(pkg));
  await row.getByText('Remove').click();
  await other.locator('.state').filter({ hasText: 'Not downloaded' }).waitFor();
  assert.deepEqual(await compilerFiles(other), []);
});

test('mobile workspace, completion and editing a legacy link', async (t) => {
  const fragment = '#b=' + Buffer.from('echo "from link"').toString('base64url');
  const page = await open(t, fragment);
  for (const [width, height] of [
    [320, 568],
    [390, 844],
    [667, 375],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height });
    const box = await page.locator('.CodeMirror').boundingBox();
    const run = await page.locator('#run').boundingBox();
    assert.ok(box.height > 200 && box.y + box.height <= height);
    assert.ok(run.y + run.height <= height && run.x + run.width <= width);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
    await page.click('nav [data-view=results]');
    const format = await page.locator('.format').first().boundingBox();
    const copy = await page.locator('.copy').first().boundingBox();
    assert.ok(format.y < copy.y + copy.height && copy.y < format.y + format.height);
    assert.ok(format.x + format.width <= copy.x && copy.x + copy.width <= width);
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
  await page.waitForFunction(
    () =>
      document.querySelector('#run span').textContent !== 'Stop' &&
      document.querySelector('.output').textContent !== '',
  );
  await page.click('nav [data-view=editor]');
  assert.equal(await source(page), 'echo "from link"\necho 100');
});

test(
  'Nim: run the linked program, keep compile output separate and propagate quit',
  { skip: !nim },
  async (t) => {
    const page = await open(t);
    const results = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nim');
      const stages = new Set();
      compiler.update = () => stages.add(compiler.stage);
      const program = await compiler.start(`import std/[os, times, random, sysrand]
static: echo "checking"
when nimvm: echo "interpreted"
else:
  randomize()
  doAssert now().year > 2000 and urandom(300).len == 300
  doAssert not fileExists("/tmp/main.nim")
  stdout.write "running"
  stderr.write "log"
  quit(7)`);
      const failed = await compiler.start('proc missing() {.importc: "absent_symbol".}\nmissing()');
      return { program, failed, stages: [...stages] };
    });
    const { program, failed, stages } = results;
    assert.equal(program?.code, 7, JSON.stringify(results));
    assert.equal(program.output, 'running');
    assert.equal(program.stderr, 'checking\nlog');
    assert.ok(['Checking', 'Compiling', 'Running'].every((s) => stages.includes(s)));
    assert.equal(failed.code, 1);
    assert.equal(failed.output, '');
    assert.match(failed.stderr, /wasm-ld: error: .*undefined symbol: absent_symbol/);
  },
);

test('Nimony: generic instantiation, generated WASM and semantic errors', { skip: !nimony }, async (t) => {
  const page = await open(t);
  const results = await page.evaluate(async () => {
    const { catalog } = await import(window.workspace);
    const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nimony');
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
  assert.ok(['Checking', 'Compiling', 'Running'].every((s) => results.stages.includes(s)));
  const error = results.accessed.diagnostics.find((d) => d.level === 'Error');
  assert.equal(error?.line, 4, JSON.stringify(results));
  assert.match(error.message, /raises/);
  assert.equal(results.unavailable.output, '');
  assert.match(results.unavailable.stderr, /Module unavailable/);
  assert.equal(results.missingImport.output, '');
  assert.match(results.missingImport.diagnostics[0].message, /import std\/syncio/);
});

test('Enter inserts a newline even with an active completion', async (t) => {
  const page = await open(t, '#b=');
  await page.click('#editor');
  await page.keyboard.type('var n: int');
  await page.waitForSelector('#hints button.active');
  await page.keyboard.press('Enter');
  assert.equal(await source(page), 'var n: int\n');
  assert.ok(await page.isHidden('#hints'));
});

test('same-tab share links update code and panes only after confirming edits', async (t) => {
  const page = await open(t);
  const id = (packages[1] || packages[0]).id;
  const first = '#b=ZWNobyAyNQ&v=' + id;
  await page.goto(helpers.url + first);
  await page.waitForFunction(() => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 25');
  assert.deepEqual(await page.locator('article .compiler').evaluateAll((all) => all.map((el) => el.value)), [
    id,
  ]);
  await setSource(page, 'echo 26');
  const next = '#b=' + Buffer.from('echo "😀"').toString('base64url') + '&v=' + packages[0].id;
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.goto(helpers.url + next);
  await page.waitForURL(helpers.url + first);
  assert.equal(await source(page), 'echo 26');
  assert.equal(await page.inputValue('article .compiler'), id);
  page.once('dialog', (dialog) => dialog.accept());
  await page.goto(helpers.url + next);
  await page.waitForFunction(
    () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo "😀"',
  );
  assert.equal(await page.inputValue('article .compiler'), packages[0].id);
  assert.equal(await page.innerText('.output'), '');
});

test(
  'queued compilers cannot be installed separately during Run all',
  { skip: !nim || !nimony || packages.length < 3 },
  async (t) => {
    const page = await open(t);
    // Hold the first two real downloads until the manager has opened.
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(/\.wasm\?/, async (route) => {
      await gate;
      await route.continue();
    });
    await page.click('#compare');
    await page.click('#run');
    try {
      await page.locator('.state').filter({ hasText: 'Queued' }).first().waitFor();
      await page.click('#manage');
      const button = page.locator('.entry button').nth(2);
      assert.ok(await button.isDisabled());
      assert.equal(await button.textContent(), 'Queued');
      await page.click('#dismiss');
    } finally {
      release();
    }
    await waitForExit(page, 0);
    assert.deepEqual(
      await page.locator('.output').allTextContents(),
      Array(3).fill('3 -> 14\n5 -> 55\n10 -> 385\n'),
    );
  },
);

test(
  'Diff ignores warnings, marks missing lines and compares long output',
  { skip: !nim || !nimony },
  async (t) => {
    const page = await open(t);
    const compare = async (body) => {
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
  },
);

test('Nim runtime errors keep their stack trace after a warning', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id);
  await setSource(page, '{.warning: "demo".}\nproc check() = doAssert false\ncheck()');
  await run(page, 1);
  const text = await page.innerText('.output');
  assert.equal(text.match(/demo/g)?.length, 1);
  assert.match(text, /main\.nim\(3[\s\S]*Error: unhandled exception: .*main\.nim\(2, \d+\).*AssertionDefect/);
  await page.locator('.stderr button').last().click();
  assert.equal(
    await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getCursor().line),
    1,
  );
  assert.ok(!text.includes('\x1b'));
  assert.doesNotMatch(text, /errno: 29/);
});

test('runtime navigation preserves an unterminated stderr prefix', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id);
  for (const prefix of ['some error: ', 'out/data']) {
    await setSource(page, `stderr.write "${prefix}"\nraise newException(ValueError, "demo")`);
    await run(page, 1);
    const trace = await page.textContent('.stderr');
    assert.ok(trace.startsWith(prefix));
    assert.match(
      trace.slice(prefix.length),
      /^\/tmp\/main\.nim\(2\) +main\nError: unhandled exception: demo \[ValueError\]/,
    );
    assert.deepEqual(await page.locator('.stderr button.issue').allTextContents(), ['/tmp/main.nim(2)']);
    assert.match(await page.textContent('#diagnostic span'), /2:1 Error: unhandled exception: demo/);
    await page.click('.stderr button.issue');
    const cursor = await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getCursor());
    assert.deepEqual([cursor.line, cursor.ch], [1, 0]);
    assert.equal(await page.textContent('.stderr'), trace);
  }
});

test('diagnostic after the initial BOM points to the identifier', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id);
  const text = '\ufeffecho abcdefghijk';
  await setSource(page, text);
  await run(page, 1);
  await page.locator('button.issue').filter({ hasText: 'main.nim:1:6' }).first().click();
  assert.equal(await source(page), text);
  assert.equal(await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getCursor().ch), 6);
});

test(
  'runtime links prefer structured locations, then the innermost user frame',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const cursor = () =>
      page.evaluate(() => {
        const { line, ch } = document.querySelector('.CodeMirror').CodeMirror.getCursor();
        return [line, ch];
      });
    await setSource(
      page,
      '{.warning: "demo".}\nproc check() = doAssert false\nproc outer() = check()\nouter()',
    );
    await run(page, 1);
    const trace = await page.textContent('.stderr');
    const column = +trace.match(/main\.nim\(2, (\d+)\).*AssertionDefect/)[1];
    assert.ok((await page.textContent('#diagnostic span')).includes(`2:${column} `));
    await page.locator('.stderr button.issue').click();
    assert.deepEqual(await cursor(), [1, column - 1]);
    assert.equal(await page.textContent('.stderr'), trace);

    const line = 'echo "😆"; echo parseInt("hello")';
    await setSource(page, 'import std/strutils\n' + line);
    await run(page, 1);
    await page.click('button.issue');
    assert.deepEqual(await cursor(), [1, 0]); // C runtime frames contain lines, not columns

    await setSource(page, 'import std/macros\nmacro fail(x: untyped): untyped = error("bad", x)\nfail(123)');
    await run(page, 1);
    assert.match(await page.textContent('.stderr'), /main\.nim\(2,/);
    await page.click('button.issue');
    assert.deepEqual(await cursor(), [2, 5]); // structured location is the argument, not the macro

    await setSource(page, 'import std/dom');
    await run(page, 1);
    assert.match(await page.textContent('.issue'), /dom\.nim/);
    assert.equal(await page.locator('button.issue').count(), 0);
    assert.ok(await page.isHidden('#diagnostic'));
  },
);

test('output limit counts UTF-8 bytes including newlines in both engines', async (t) => {
  const page = await open(t);
  for (const pkg of [nim, nimony].filter(Boolean)) {
    const results = await page.evaluate(async (id) => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.id === id);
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

test(
  'Nim counts compile-time NUL bytes and stops before running an over-budget program',
  { skip: !nim },
  async (t) => {
    const page = await open(t);
    const { valid, overflow, stages } = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nim');
      const valid = await compiler.start('static: echo "a\\0b"\necho "c\\0d"');
      const stages = [];
      compiler.update = () => stages.push(compiler.stage);
      const overflow = await compiler.start(
        'import std/strutils\nstatic: echo "\\0".repeat(262145)\necho "done"',
      );
      return { valid, overflow, stages };
    });
    assert.equal(valid.code, 0);
    assert.equal(valid.stderr, 'a\0b\n');
    assert.equal(valid.output, 'c\0d\n');
    assert.equal(overflow.code, 1);
    assert.equal(overflow.output, '');
    assert.equal(overflow.stderr, 'Output limit reached (256 KiB)\n');
    assert.ok(!stages.includes('Running'));
  },
);

test('stdout preserves NUL bytes and excludes stderr and compiler traces', async (t) => {
  const page = await open(t);
  const results = await page.evaluate(async () => {
    const { catalog } = await import(window.workspace);
    const compilers = await catalog(() => {});
    const results = {};
    for (const engine of ['Nim', 'Nimony']) {
      const compiler = compilers.find((c) => c.engine === engine);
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
    assert.equal(results[engine].stderr, 'log\n');
  }
  if (nimony) {
    assert.equal(results.trace.code, 1);
    assert.equal(results.trace.output, '');
    assert.match(results.trace.stderr, /Trace: instantiation from here/);
  }
});

test('cancelling Back and Forward keeps both share links, the draft and the history order', async (t) => {
  const first = helpers.url + '#b=ZWNobyAxMA',
    second = helpers.url + '#b=ZWNobyAyMA';
  const page = await open(t, '#b=ZWNobyAxMA');
  await page.goto(second);
  await page.waitForFunction(() => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 20');
  for (const [move, from, to, edit, expected] of [
    ['goBack', second, first, 'echo 21', 'echo 10'],
    ['goForward', first, second, 'echo 11', 'echo 21'],
  ]) {
    await setSource(page, edit);
    page.once('dialog', (dialog) => dialog.dismiss());
    await page[move]();
    await page.waitForURL(from);
    assert.equal(await source(page), edit);
    page.once('dialog', (dialog) => dialog.accept());
    await page[move]();
    await page.waitForURL(to);
    await page.waitForFunction(
      (value) => document.querySelector('.CodeMirror').CodeMirror.getValue() === value,
      expected,
    );
  }
});

test('Back and Forward ask before discarding flag-only edits', async (t) => {
  const first = helpers.url + '#flags=-d:pilot=First',
    second = helpers.url + '#flags=-d:pilot=Second';
  const page = await open(t, '#flags=-d:pilot=First');
  await page.goto(second);
  await page.waitForFunction(() => document.querySelector('#flags').title === '-d:pilot=Second');
  for (const [move, from, to, edit, expected] of [
    ['goBack', second, first, '-d:pilot=B', '-d:pilot=First'],
    ['goForward', first, second, '-d:pilot=A', '-d:pilot=B'],
  ]) {
    await page.click('#flags');
    await page.fill('#compiler-flags', edit);
    await page.click('#apply-flags');
    page.once('dialog', (dialog) => dialog.dismiss());
    await page[move]();
    await page.waitForURL(from);
    assert.equal(await page.getAttribute('#flags', 'title'), edit);
    page.once('dialog', (dialog) => dialog.accept());
    await page[move]();
    await page.waitForURL(to);
    await page.waitForFunction((value) => document.querySelector('#flags').title === value, expected);
  }
});

test('one workspace initializes the download manager', async (t) => {
  const page = await open(t);
  await assertWorkspacePreload(page);
  await page.click('#manage');
  await page.locator('#inventory .entry').first().getByText('Download', { exact: true }).waitFor();
});

async function denyNextCompilerLock(page) {
  await page.evaluate(() => {
    const request = navigator.locks.request;
    navigator.locks.request = async function (...args) {
      if (args[0] !== 'nimplay-compilers-v1') return request.apply(this, args);
      navigator.locks.request = request;
      throw new DOMException('Storage access denied', 'SecurityError');
    };
  });
}

test('manager Retry reports a storage failure before any download starts', async (t) => {
  const page = await open(t, '#v=' + packages[0].id);
  await page.click('#manage');
  const row = page.locator('#inventory .entry').first();
  const requested = trackPackageDownloads(page);
  await denyNextCompilerLock(page);
  await row.getByText('Download', { exact: true }).click();
  await row.getByText('Storage access denied').waitFor();
  assert.deepEqual(requested, []);
  await row.getByText('Retry', { exact: true }).click();
  await row.getByText(/^Downloaded/).waitFor();
});

test('a failed fallback download does not override a verified installation', async (t) => {
  const page = await open(t, '#v=' + packages[0].id);
  const row = await installFirst(page);
  await page.evaluate(() => {
    const keys = Cache.prototype.keys;
    Cache.prototype.keys = async function () {
      Cache.prototype.keys = keys;
      throw new DOMException('Unavailable', 'InvalidStateError');
    };
  });
  await page.route(/\.wasm\?/, (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.click('#run');
  const error = page.locator('.load-error');
  await error.getByText(/HTTP 503/).waitFor();
  // Check the existing inventory first, then reopen with a working refresh.
  await denyNextCompilerLock(page);
  await page.click('#manage');
  assert.match(await row.locator('span').textContent(), /^Downloaded/);
  await page.click('#dismiss');
  await page.click('#manage');
  await row.getByText('Remove', { exact: true }).waitFor();
  assert.match(await row.locator('span').textContent(), /^Downloaded/);
  assert.match(await error.textContent(), /HTTP 503/);
});

test('manager Retry recognizes a returned download failure', async (t) => {
  const page = await open(t);
  await page.route(/\.wasm\?/, (route) => route.fulfill({ status: 503 }));
  const result = await page.evaluate(async () => {
    const { catalog } = await import(window.workspace);
    const [compiler] = await catalog(() => {});
    // Report the domain error as a typed result.
    const load = compiler.ensureFiles.bind(compiler);
    compiler.ensureFiles = (...args) => load(...args).catch((error) => error);
    await compiler.install();
    return { error: compiler.error, retry: compiler.canRetry(compiler) };
  });
  assert.match(result.error, /HTTP 503/);
  assert.ok(result.retry);
});

test('a successful manager Retry clears a run download error without running again', async (t) => {
  const pkg = nim || nimony;
  const page = await open(t, '#v=' + pkg.id);
  await page.route(/\.wasm\?/, (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.click('#run');
  await page.locator('.output').filter({ hasText: 'HTTP 503' }).waitFor();
  await page.click('#manage');
  const row = page.locator('.entry').first();
  await row.getByText('Retry').click();
  await row.getByText('Remove').waitFor();
  assert.equal(await page.textContent('.state'), pkg.files['stdlib.json'] ? 'Ready' : 'Downloaded');
  assert.equal(await page.textContent('.output'), '');
  await row.getByText('Remove').click();
  await row.getByText(/^Not downloaded/).waitFor();
  assert.match(await page.textContent('.state'), /Not downloaded/);
  assert.equal(await page.textContent('.output'), '');
});

// Count actual worker lifetimes rather than inferring concurrency from UI text.
async function trackWorkers(page) {
  await page.evaluate(() => {
    const stats = (window.workerStats = { active: 0, peak: 0, started: 0 });
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        stats.started++;
        stats.peak = Math.max(stats.peak, ++stats.active);
      }
      terminate() {
        stats.active--;
        super.terminate();
      }
    };
  });
}

test('Workers: cancellation, timeout and workspace teardown release workers and timers', async (t) => {
  const page = await open(t, '#v=' + (nimony || nim).id, { memory: 4 });
  // Supply the same abort signal as Playground's onMount cleanup.
  const workspace = await page.evaluate(() => new URL(window.workspace, location).href);
  await page.route(workspace, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `import { start as launch } from '${workspace}?original';
        export function start(options) {
          const controller = new AbortController();
          window.unmount = () => controller.abort();
          return launch({ ...options, signal: controller.signal });
        }`,
    }),
  );
  await page.reload();
  await page.waitForSelector('#run:enabled');
  await page.clock.install();
  await page.evaluate(() => {
    const timers = new Set();
    const schedule = window.setTimeout,
      cancel = window.clearTimeout;
    window.setTimeout = (fn, delay, ...args) => {
      const id = schedule(fn, delay, ...args);
      if (delay === 30000) timers.add(id);
      return id;
    };
    window.clearTimeout = (id) => {
      timers.delete(id);
      cancel(id);
    };
    const workers = (window.workers = []);
    window.Worker = class extends Worker {
      postMessage() {
        // Keep the worker alive without letting it finish the job.
        workers.push(this);
      }
      terminate() {
        if (this.closed || this.onmessage || this.onerror || this.onmessageerror)
          throw Error('Worker cleanup');
        this.closed = true;
        super.terminate();
      }
    };
    window.active = () => [workers.filter((worker) => !worker.closed).length, timers.size];
  });
  const start = async (count) => {
    await page.click('#run');
    await page.keyboard.press('Shift+Alt+f');
    await page.waitForFunction((n) => window.workers.length === n, count);
    assert.deepEqual(await page.evaluate(() => window.active()), [2, 2]);
  };
  await start(2);
  await page.keyboard.press('Shift+Alt+f');
  await page.waitForFunction(() => window.workers.length === 3);
  assert.deepEqual(await page.evaluate(() => window.active()), [2, 2]);
  await page.clock.fastForward(30000);
  await page.locator('.output').filter({ hasText: 'Execution timed out' }).waitFor();
  assert.match(await page.textContent('#notice'), /Formatting timed out/);
  assert.deepEqual(await page.evaluate(() => window.active()), [0, 0]);
  await start(5);
  await page.click('#manage');
  // Keep the manager waiting on its own lock while both workers are active.
  const pending = async () =>
    (await navigator.locks.query()).pending.filter((lock) => lock.name === 'nimplay-compilers-v1').length;
  await page.evaluate(
    () =>
      new Promise((ready) => {
        navigator.locks.request(
          'nimplay-compilers-v1',
          () =>
            new Promise((release) => {
              window.release = release;
              ready();
            }),
        );
      }),
  );
  try {
    if (packages.length > 1) {
      await page.locator('.entry').getByText('Download', { exact: true }).first().click();
      await page.waitForFunction(pending);
    }
    await page.evaluate(() => window.unmount());
    assert.deepEqual(
      [...(await page.evaluate(() => window.active())), await page.evaluate(pending)],
      [0, 0, 0],
    );
  } finally {
    await page.evaluate(() => window.release());
  }
});

const versions = packages
  .filter((p) => p.engine === 'Nim')
  .slice(0, 6)
  .map((p) => p.id);
test(
  'six individual runs share two slots; Diff keeps unchanged panes and groups adjacent changes',
  { skip: versions.length < 6 },
  async (t) => {
    const page = await open(t, '#v=' + versions.join(','), { memory: 8 });
    await trackWorkers(page);
    await setSource(page, 'for i in 1..4000: echo NimVersion');
    await page.evaluate(() => document.querySelectorAll('.single').forEach((button) => button.click()));
    await waitForExit(page, 0);
    assert.deepEqual(await page.evaluate(() => window.workerStats), { active: 0, peak: 2, started: 6 });
    await page.click('#diff');
    await page.waitForSelector('mark');
    assert.equal(await page.locator('mark').count(), 5);
    assert.deepEqual(
      await page.locator('.result').allTextContents(),
      versions.map((v) => `${v}\n`.repeat(4000)),
    );
    // Re-running a non-reference pane must not replace its neighbours' nodes.
    await page.evaluate(() => {
      window.outputNodes = () =>
        Array.from(document.querySelectorAll('.result'), (el, i) =>
          i ? el.querySelector('mark') : el.lastElementChild,
        );
      window.original = window.outputNodes();
      document.querySelectorAll('.single')[2].click();
    });
    await page.waitForFunction(() => window.workerStats.started === 7 && window.workerStats.active === 0);
    await waitForExit(page, 0);
    assert.deepEqual(
      await page.evaluate(() => window.outputNodes().map((el, i) => !!el && window.original[i] === el)),
      [true, true, false, true, true, true],
    );
    await page.locator('.close').first().click();
    await page.waitForFunction(() => document.querySelectorAll('mark').length === 4);
    assert.equal(await page.locator('article').first().locator('mark').count(), 0);
  },
);

test(
  'Nim versions share one WASI download across cancellation, reload and removal',
  { skip: versions.length < 2 },
  async (t) => {
    const ids = versions.slice(0, 2);
    const page = await open(t, '#v=' + ids.join(','));
    const shared = Object.entries(nim.files).filter(([, f]) => f.folder === 'wasi');
    const size =
      packages
        .filter((p) => ids.includes(p.id))
        .flatMap((p) => runFiles(p).map((name) => p.files[name]))
        .reduce((n, f) => n + f.size, 0) - shared.reduce((n, [, f]) => n + f.size, 0);
    assert.ok((await page.innerText('#run')).includes((size / 1e6).toFixed(1) + ' MB'));
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const requests = [];
    await page.route('**/compilers/wasi/**', async (route) => {
      requests.push(route.request().url());
      await gate;
      await route.continue();
    });
    await page.click('#manage');
    const rows = page.locator('.entry');
    await rows.nth(0).getByText('Download', { exact: true }).click();
    await rows.nth(1).getByText('Download', { exact: true }).click();
    await rows.nth(1).locator('progress:visible').waitFor();
    await rows.nth(0).getByText('Cancel').click();
    release();
    await rows.nth(1).getByText('Remove').waitFor();
    await rows.nth(0).getByText('Download', { exact: true }).click();
    await rows.nth(0).getByText('Remove').waitFor();
    await page.reload();
    await page.click('#manage');
    await rows.nth(1).getByText('Remove').click();
    await rows.nth(1).getByText('Download', { exact: true }).waitFor();
    await page.click('#dismiss');
    await page.locator('article .single').first().click();
    await page.locator('article .state').first().filter({ hasText: 'Exit 0' }).waitFor();
    assert.equal(requests.length, shared.length);
    await page.click('#manage');
    await rows.nth(0).getByText('Remove').click();
    await rows.nth(0).getByText('Download', { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(async () => (await (await caches.open('nimplay-compilers-v1')).keys()).length),
      0,
    );
  },
);

async function cachedFiles(page) {
  return page.evaluate(async () => {
    const cache = await caches.open('nimplay-compilers-v1');
    return (await cache.keys()).map((req) => req.url).sort();
  });
}

// Cache notifications are optional. Exercise the lock and inventory checks
// with stale tab-local state, not just BroadcastChannel's fast path.
async function ignoreCacheUpdates(...pages) {
  await Promise.all(
    pages.map((page) =>
      page.evaluate(async () => {
        const { cacheChanges } = await import(window.workspace);
        if (cacheChanges) cacheChanges.onmessage = null;
      }),
    ),
  );
}

async function installFirst(page) {
  await page.click('#manage');
  const row = page.locator('.entry').first();
  await row.getByText('Download', { exact: true }).click();
  await row.getByText(/^Downloaded/).waitFor();
  await page.click('#dismiss');
  return row;
}

test(
  'restoring the shared SDK cannot publish a damaged frontend as downloaded',
  { skip: versions.length < 2 },
  async (t) => {
    const [a, b] = versions;
    const page = await open(t, '#v=' + a);
    const first = await installFirst(page);
    await evictFile(page, 'wasi.js');
    await corruptFile(page, 'nim.wasm');
    await page.click('#manage');
    await first.getByText(/^Partial/).waitFor();
    const second = page
      .locator('.entry')
      .filter({ hasText: 'Nim ' + b })
      .first();
    await second.getByText('Download', { exact: true }).click();
    await second.getByText(/^Downloaded/).waitFor();
    assert.match(await first.locator('span').textContent(), /Not verified/);
    assert.deepEqual(await first.locator('button').allTextContents(), ['Verify', 'Remove']);
    await page.click('#dismiss');
    const requested = trackPackageDownloads(page);
    await setSource(page, 'echo NimVersion');
    await run(page);
    assert.deepEqual(requested, ['nim.wasm']);
    assert.equal(await page.textContent('.output'), a + '\n');
    await page.click('#manage');
    await first.getByText('Verify', { exact: true }).click();
    await first.getByText(/^Downloaded/).waitFor();
    await page.reload();
    await page.waitForSelector('#run:enabled');
    await setSource(page, 'echo NimVersion');
    await run(page);
    assert.equal(await page.textContent('.output'), a + '\n');
    assert.deepEqual(requested, ['nim.wasm']);
  },
);

test(
  'Verify checks a cached package without running it and Run checks the bytes again',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const row = await installFirst(page);
    await page.reload();
    await page.waitForSelector('#run:enabled');
    await trackWorkers(page);
    const requested = trackPackageDownloads(page);
    await page.click('#manage');
    await row.getByText('Verify', { exact: true }).click();
    await row.getByText(/^Downloaded/).waitFor();
    await page.click('#dismiss');
    assert.deepEqual(requested, []);
    assert.equal(await page.evaluate(() => window.workerStats.started), 0);
    await corruptFile(page, 'wasi.js');
    await setSource(page, 'echo NimVersion');
    await run(page);
    assert.deepEqual(requested, ['wasi.js']);
    assert.equal(await page.textContent('.output'), nim.version + '\n');
  },
);

test('validating a catalog preserves the revision used by existing tabs', async (t) => {
  const page = await open(t);
  const expected = createHash('sha256').update(JSON.stringify(packages)).digest('hex');
  assert.equal(await page.evaluate(() => localStorage.getItem('nimplay-compilers-v1:catalog')), expected);
});

test('an old catalog cannot prune a new deployment after WASI changes', { skip: !nim }, async (t) => {
  const old = await open(t, '#v=' + nim.id);
  await ignoreCacheUpdates(old);
  await installFirst(old);
  const current = await old.context().newPage();
  // Serve a second real SDK revision in this tab only, keeping the other
  // seven files identical so deleting even known URLs would break it.
  const js = readFileSync(resolve(root, 'compilers/wasi/wasi.js'), 'utf8') + '\n// new build\n';
  const sha256 = createHash('sha256').update(js).digest('hex');
  const entries = structuredClone(packages);
  for (const pkg of entries) {
    if (pkg.engine === 'Nim') Object.assign(pkg.files['wasi.js'], { sha256, size: Buffer.byteLength(js) });
  }
  await current.route('**/compilers/index.json', (route) => route.fulfill({ json: entries }));
  await current.route('**/compilers/wasi/wasi.js?*', (route) => route.fulfill({ body: js }));
  await current.goto(helpers.url + '#v=' + nim.id);
  await installFirst(current);
  const installed = await cachedFiles(current);
  assert.equal(installed.length, Object.keys(nim.files).length);
  await old.click('#run');
  await old.waitForFunction(() => /Failed|Exit/.test(document.querySelector('.state').textContent));
  assert.deepEqual(await cachedFiles(current), installed);
  await current.route('**/compilers/**', (route) => route.abort());
  await setSource(current, 'echo NimVersion');
  await run(current);
  assert.equal(await current.textContent('.output'), nim.version + '\n');
});

test(
  'already-open tabs reuse the SDK and complete installations without refetching',
  { skip: versions.length < 2 },
  async (t) => {
    const [a, b] = versions;
    const first = await open(t, '#v=' + a);
    const second = await first.context().newPage();
    await second.goto(helpers.url + '#v=' + b);
    await second.waitForSelector('#run:enabled');
    await ignoreCacheUpdates(first, second);
    await installFirst(first);
    const shared = [];
    await second.route('**/compilers/wasi/**', (route) => {
      shared.push(route.request().url());
      return route.continue();
    });
    await installFirst(second);
    assert.deepEqual(shared, []);
    await first.route('**/compilers/**', (route) => route.abort());
    await first.selectOption('article .compiler', b);
    await setSource(first, 'echo NimVersion');
    await run(first);
    assert.equal(await first.textContent('.output'), b + '\n');
  },
);

test(
  'Stop cancels a queued cache lock without reading files or occupying the run slot',
  { skip: versions.length < 2 },
  async (t) => {
    const page = await open(t, '#v=' + versions.slice(0, 2).join(','), { memory: 4 });
    await installFirst(page);
    const holder = await page.context().newPage();
    await holder.goto(helpers.url);
    await holder.waitForSelector('#run:enabled');
    const hold = () =>
      holder.evaluate(
        () =>
          new Promise((ready) => {
            window.holding = navigator.locks.request(
              'nimplay-compilers-v1',
              () =>
                new Promise((release) => {
                  window.release = release;
                  ready();
                }),
            );
          }),
      );
    const release = () =>
      holder.evaluate(() => {
        window.release();
        return window.holding;
      });
    await page.evaluate(() => {
      window.reads = 0;
      const match = Cache.prototype.match;
      Cache.prototype.match = function (...args) {
        window.reads++;
        return match.apply(this, args);
      };
    });
    const singles = page.locator('.single');
    const pending = async () =>
      (await navigator.locks.query()).pending.some((l) => l.name === 'nimplay-compilers-v1');
    async function stopWaiting(i) {
      await singles.nth(i).click();
      await page.waitForFunction(pending);
      await page.click('#run');
      await page.locator('#run').filter({ hasText: 'Download & run' }).waitFor({ timeout: 3000 });
      assert.equal(await page.evaluate(pending), false);
    }
    await hold();
    try {
      // Cached load, then pre-download check in the same execution slot.
      await stopWaiting(0);
      await stopWaiting(1);
    } finally {
      await release();
    }
    // Let preflight through but block the commit once downloads have begun.
    const files = await cachedFiles(page);
    await page.route(
      '**/nim.wasm?*',
      async (route) => {
        await hold();
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await stopWaiting(1);
    } finally {
      await release();
    }
    assert.deepEqual(await cachedFiles(page), files);
    assert.equal(await page.evaluate(() => window.reads), 0);
  },
);

test(
  'removing a Nim version preserves the shared SDK installed by another tab',
  { skip: versions.length < 2 },
  async (t) => {
    const [a, b] = versions;
    const first = await open(t, '#v=' + a);
    const rowA = await installFirst(first);
    const second = await first.context().newPage();
    second.setDefaultTimeout(15000);
    await second.goto(helpers.url + '#v=' + b);
    const rowB = await installFirst(second);
    await first.click('#manage');
    await rowA.getByText('Remove').click();
    await rowA.getByText('Download', { exact: true }).waitFor();
    await second.route('**/compilers/**', (route) => route.abort());
    await setSource(second, 'echo NimVersion');
    await run(second);
    assert.equal(await second.textContent('.output'), b + '\n');
    await second.click('#manage');
    await rowB.getByText('Remove').click();
    await rowB.getByText('Download', { exact: true }).waitFor();
    assert.deepEqual(await cachedFiles(second), []);
  },
);

test(
  'Run all shares finished SDK downloads while the first repair is waiting to commit',
  { skip: versions.length < 2 },
  async (t) => {
    const [a, b] = versions;
    const page = await open(t, `#v=${a},${b}`, { memory: 8 });
    await run(page);
    const installed = await cachedFiles(page);
    const missing = ['clang.wasm.gz', 'lld.wasm.gz'];
    for (const file of missing) await evictFile(page, file);
    const requested = trackPackageDownloads(page);
    await setSource(page, 'echo NimVersion');

    // Hold the second pane's cache read until the first has finished its
    // downloads and is queued for the same lock. No network timing assumptions.
    await page.evaluate((id) => {
      const match = Cache.prototype.match;
      Cache.prototype.match = async function (url) {
        if (url.includes(`/${id}/nim.wasm?`)) {
          Cache.prototype.match = match;
          while (
            !(await navigator.locks.query()).pending.some((lock) => lock.name === 'nimplay-compilers-v1')
          ) {
            await new Promise(requestAnimationFrame);
          }
        }
        return match.call(this, url);
      };
    }, b);
    await run(page);
    assert.deepEqual(await page.locator('.output').allTextContents(), [a + '\n', b + '\n']);
    assert.deepEqual(requested.sort(), missing);
    assert.deepEqual(await cachedFiles(page), installed);
  },
);

test(
  'a failed eviction repair keeps the partial frontend and SDK until explicit removal',
  { skip: versions.length < 2 },
  async (t) => {
    const [a, b] = versions;
    const page = await open(t, `#v=${a},${b}`);
    await run(page);
    await evictFile(page, `${a}/nim.wasm`);
    const surviving = await cachedFiles(page);
    const requested = trackPackageDownloads(page);
    await page.route('**/nim.wasm?*', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.locator('.single').first().click();
    await page.locator('.state').first().filter({ hasText: 'Failed' }).waitFor();
    assert.deepEqual(await cachedFiles(page), surviving);
    assert.deepEqual(requested, ['nim.wasm']);
    await page.click('#manage');
    const rows = page.locator('.entry');
    await rows.nth(1).getByText('Remove').click();
    await rows
      .nth(1)
      .getByText(/^Not downloaded/)
      .waitFor();
    assert.deepEqual(
      await cachedFiles(page),
      surviving.filter((url) => !url.includes(`/${b}/`)),
    );
    await rows.first().getByText('Retry').click();
    await rows
      .first()
      .getByText(/Library index missing/)
      .waitFor();
    assert.deepEqual(requested, ['nim.wasm', 'nim.wasm']);
    await rows.first().getByText('Remove').click();
    await rows
      .first()
      .getByText(/^Not downloaded/)
      .waitFor();
    assert.deepEqual(await cachedFiles(page), []);
  },
);

test(
  'dense Diff highlights 10,000 alternating changes without rebuilding or scrolling the text',
  { skip: versions.length < 6 },
  async (t) => {
    const page = await open(t, '#v=' + versions.join(','));
    await setSource(page, 'for i in 1..4000:\n  if i mod 2 == 0: echo NimVersion\n  else: echo "same"');
    await run(page);
    await page.evaluate(() => {
      window.nodes = [...document.querySelectorAll('.result')].map((el) => el.lastChild.firstChild);
      document.querySelectorAll('.output')[1].scrollTop = 5000;
    });
    await page.click('#diff');
    await page.waitForFunction(() => CSS.highlights.get('diff').size === 10000);
    assert.equal(await page.locator('.result mark').count(), 0);
    assert.deepEqual(
      await page.locator('.result').allTextContents(),
      versions.map((v) => `same\n${v}\n`.repeat(2000)),
    );
    assert.ok(
      await page.evaluate(
        (ids) =>
          [...CSS.highlights.get('diff')].every((range) => {
            const i = window.nodes.indexOf(range.startContainer);
            return i > 0 && range.startContainer.data.slice(range.startOffset, range.endOffset) === ids[i];
          }),
        versions,
      ),
    );
    assert.equal(
      await page
        .locator('.output')
        .nth(1)
        .evaluate((el) => el.scrollTop),
      5000,
    );
    await page.locator('.close').last().click();
    await page.waitForFunction(() => CSS.highlights.get('diff').size === 8000);
    await page.click('#diff');
    await page.waitForFunction(() => !CSS.highlights.get('diff').size);
    assert.ok(await page.evaluate(() => window.nodes.slice(0, 5).every((node) => node.isConnected)));
    assert.equal(
      await page
        .locator('.output')
        .nth(1)
        .evaluate((el) => el.scrollTop),
      5000,
    );
  },
);

test(
  'dense Diff and the mark fallback label empty and missing lines without changing Copy',
  { skip: versions.length < 2 },
  async (t) => {
    const page = await open(t, '#v=' + versions.slice(0, 2).join(','));
    for (const fallback of [false, true]) {
      if (fallback) {
        await page.addInitScript(() => {
          window.Highlight = undefined;
        });
        await page.reload();
        await page.waitForSelector('#run:enabled');
      }
      await page.evaluate(() => {
        navigator.clipboard.writeText = async (value) => {
          window.copied = value;
        };
      });
      await setSource(
        page,
        `for i in 1..100:
  echo "😆"
  when NimVersion == "${versions[0]}": echo "line"
  else: echo ""
when NimVersion == "${versions[0]}": echo "extra"`,
      );
      await run(page);
      await page.click('#diff');
      const output = page.locator('.result').last();
      await output.filter({ hasText: 'Missing line' }).waitFor();
      assert.equal(await output.textContent(), '😆\nEmpty line\n'.repeat(100) + 'Missing line');
      const marked = await page.evaluate(() =>
        window.Highlight
          ? [...CSS.highlights.get('diff')].map((r) =>
              r.startContainer.data.slice(r.startOffset, r.endOffset),
            )
          : [...document.querySelectorAll('mark')].map((el) => el.textContent),
      );
      assert.deepEqual(marked, [...Array(99).fill('Empty line'), 'Empty line\nMissing line']);
      await page.locator('.copy').last().click();
      assert.equal(await page.evaluate(() => window.copied), '😆\n\n'.repeat(100));
    }
  },
);

test(
  'low memory: cancelling queued individual runs and stopping all releases the single slot',
  { skip: versions.length < 3 },
  async (t) => {
    const page = await open(t, '#v=' + versions.slice(0, 3).join(','), { memory: 4 });
    await trackWorkers(page);
    const requested = new Set();
    let release;
    const blocked = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(/\.wasm\?/, async (route) => {
      requested.add(new URL(route.request().url()).pathname.split('/').at(-2));
      await blocked;
      await route.continue();
    });
    try {
      await page.evaluate(() => document.querySelectorAll('.single').forEach((button) => button.click()));
      const queued = page.locator('.state').filter({ hasText: 'Queued' });
      await queued.nth(1).waitFor();
      await page.locator('.single').nth(1).click();
      await page.locator('.state').nth(1).filter({ hasText: 'Not downloaded' }).waitFor();
      assert.equal(await queued.count(), 1);
      await page.click('#run'); // Stop the active download and the last queued run.
      await page.locator('#run').filter({ hasText: 'Download & run' }).waitFor();
      assert.deepEqual([...requested], [versions[0]]);
      assert.equal(await page.evaluate(() => window.workerStats.started), 0);
    } finally {
      release();
    }
    await run(page);
    assert.deepEqual(await page.evaluate(() => window.workerStats), { active: 0, peak: 1, started: 3 });
  },
);

test(
  'a touch device without deviceMemory runs individual panes sequentially',
  { skip: packages.length < 2 },
  async (t) => {
    const page = await open(
      t,
      '#v=' +
        packages
          .slice(0, 2)
          .map((p) => p.id)
          .join(','),
      { touch: true },
    );
    await trackWorkers(page);
    await page.evaluate(() => document.querySelectorAll('.single').forEach((button) => button.click()));
    await waitForExit(page, 0);
    assert.deepEqual(await page.evaluate(() => window.workerStats), { active: 0, peak: 1, started: 2 });
  },
);

test('completion reuses the document index and Ctrl+Space includes recent edits', async (t) => {
  const page = await open(t, '#b=');
  await setSource(page, 'let uniqueLocal = 5\necho ');
  await page.click('#editor');
  await page.keyboard.press('Control+End');
  await page.evaluate(() => {
    const cm = document.querySelector('.CodeMirror').CodeMirror;
    const getValue = cm.getValue.bind(cm);
    window.reads = 0;
    cm.getValue = () => {
      window.reads++;
      return getValue();
    };
  });
  await page.keyboard.type('uniqu');
  await page.locator('#hints button').filter({ hasText: 'uniqueLocal' }).waitFor();
  assert.ok(await page.evaluate(() => window.reads < 2));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('let justEdited = 3\necho justE');
  await page.keyboard.press('Control+Space');
  await page.locator('#hints button').filter({ hasText: 'justEdited' }).waitFor();
  await page.keyboard.press('Tab');
  assert.match(await source(page), /echo uniqueLocal\nlet justEdited = 3\necho justEdited$/);
});

test('Run repairs only the evicted component without a manager refresh or a retry', async (t) => {
  const pkg = nim || nimony;
  const page = await open(t, '#v=' + pkg.id);
  const code = 'when not declared(echo): import std/syncio\necho 123';
  await setSource(page, code);
  await installFirst(page);
  const installed = await cachedFiles(page);
  const file = nim ? 'wasi_main.c' : Object.keys(pkg.files).find((name) => name.endsWith('.wasm'));
  await evictFile(page, file);
  const requested = trackPackageDownloads(page);
  await run(page);
  assert.deepEqual(requested, [file]);
  assert.deepEqual(await cachedFiles(page), installed);
  assert.equal(await source(page), code);
  assert.equal(await page.textContent('.output'), '123\n');
});

// Only the third-party network is stubbed. Real compiler workers must find the
// downloaded modules (including a relative import and a transitive package).
const registryURL = 'https://raw.githubusercontent.com/nim-lang/packages/master/packages.json';
const treeURL = (repo, ref = 'HEAD') =>
  `https://api.github.com/repos/example/${repo}/git/trees/${ref}?recursive=1`;
const treeId = 'c'.repeat(40);
const rawURL = (repo, path) => `https://raw.githubusercontent.com/example/${repo}/${treeId}/${path}`;
const cors = { 'access-control-allow-origin': '*' };
async function mockPackages(page, otherManifest = 'requires("common")') {
  const requests = [];
  const index = [
    {
      name: 'greeting',
      method: 'git',
      url: 'https://github.com/example/demo.git?subdir=lib',
      description: 'Friendly greetings with a localized suffix and Unicode support',
      tags: ['english'],
    },
    { name: 'common', method: 'git', url: 'https://github.com/example/common/' },
    { name: 'oldName', alias: 'common' },
    { name: 'other', method: 'git', url: 'https://github.com/example/other' },
    { name: 'sample', method: 'git', url: 'https://github.com/example/sample' },
    { name: 'unsupported', method: 'git', url: 'https://example.org/repo' },
  ];
  const repos = {
    demo: {
      'lib/greeting.nimble': `#[
srcDir = "wrong"
#[ nested ]#
requires "unsupported"
]#
description = """
requires "alsoUnused"
srcDir = "tests"
"""
srcDir = "code"
##[ A literal ]# does not close this documentation comment.
srcDir = "tests"
]##
let example = r"""
requires "notARequirement"
"""
requires "nim >= 1.6", # minimum compiler version
         "old_name >= 1.0"
task test, "not an install dependency":
  requires "unsupported"`,
      'lib/code/greeting.nim': 'import greeting/message\nexport message',
      'lib/code/greeting/message.nim':
        'import ./suffix, pkg/common\nproc hello*(): string = word & suffixText',
      'lib/code/greeting/suffix.nim': 'const suffixText* = " 🌍"',
      'lib/code/greeting/main.nim': 'echo missingName',
      'lib/code/config.nims': 'quit 1',
      'lib/code/../../main.nim': 'quit 1',
      'lib/tests/test.nim': 'quit 1',
      'code/greeting.nim': 'quit 1',
    },
    sample: {
      'src/sample.nim': 'const who* = "package"',
      'src/tmp/other.nim': 'proc doBad*() =\n  raise newException(ValueError, "bad")',
    },
    common: { 'common.nim': 'const word* = "Hello"' },
    other: {
      'other.nimble': otherManifest,
      'src/other.nim': 'import common\nexport common',
      'lib/other.nim': 'import common, sample\nexport common, sample',
    },
  };
  const files = new Map([[registryURL, JSON.stringify(index)]]);
  for (const [repo, modules] of Object.entries(repos)) {
    const tree = Object.entries(modules).map(([path, body]) => {
      files.set(rawURL(repo, path), body);
      return { type: 'blob', path, size: Buffer.byteLength(body) };
    });
    for (const ref of ['HEAD', 'v1.2.3-rc.1', treeId]) {
      files.set(treeURL(repo, ref), JSON.stringify({ sha: treeId, tree, truncated: false }));
    }
  }
  await page.route(/^https:\/\/(?:api\.github\.com|raw\.githubusercontent\.com)\//, (route) => {
    const url = route.request().url();
    requests.push(url);
    return route.fulfill({ status: files.has(url) ? 200 : 404, headers: cors, body: files.get(url) || '' });
  });
  return requests;
}

const pkgRow = (page, name) =>
  page.locator('#package-list .entry').filter({ has: page.getByText(name, { exact: true }) });

test(
  'Packages: Directory tags and commits survive Share and apply to dependencies on explicit download',
  { skip: !nim },
  async (t) => {
    const code = Buffer.from('import greeting\necho hello()').toString('base64url');
    const specs = `greeting@v1.2.3-rc.1,common@${treeId},sample`;
    const page = await open(t, '#b=');
    const requests = await mockPackages(page);
    await page.goto(helpers.url + `#b=${code}&p=${encodeURIComponent(specs)}`);
    await page.getByText('3 missing', { exact: true }).waitFor();
    assert.equal(await page.locator('.compiler').count(), 1);
    assert.equal(await page.inputValue('.compiler'), nim.id);
    assert.deepEqual(requests, []);
    assert.deepEqual(await cachedFiles(page), []);
    await page.click('#packages');
    await pkgRow(page, 'greeting@v1.2.3-rc.1').getByText('Download').waitFor();
    assert.deepEqual(requests, [registryURL]);
    await packageAction(page, 'greeting@v1.2.3-rc.1', 'Download', 'Remove');
    await packageAction(page, 'sample', 'Download', 'Remove');
    assert.deepEqual(
      requests.filter((r) => r.includes('/git/trees/')),
      [treeURL('demo', 'v1.2.3-rc.1'), treeURL('common', treeId), treeURL('sample')],
    );
    assert.ok(
      await pkgRow(page, 'common@' + treeId)
        .getByText('Remove')
        .isVisible(),
    );
    await page.click('#close-packages');
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.equal((await sharedProject(link)).packages.join(','), specs);
    requests.length = 0;
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.equal(await page.textContent('#packages span'), '3');
    await run(page);
    assert.equal(await page.textContent('.output'), 'Hello 🌍\n');
    // The unversioned sample already resolved to this exact commit.
    await page.goto(helpers.url + '#b=&p=sample@' + treeId);
    await page.waitForFunction(() => document.querySelector('#packages span').textContent === '1');
    assert.deepEqual(requests, []);
  },
);

test(
  'Packages: a mismatched cached dependency stays out of the project until explicitly replaced',
  { skip: !nim },
  async (t) => {
    const page = await open(t);
    const requests = await mockPackages(page);
    await page.click('#packages');
    await packageAction(page, 'other', 'Download', 'Remove');
    await page.click('#close-packages');
    requests.length = 0;
    const code = Buffer.from('import other\necho word').toString('base64url');
    page.once('dialog', (dialog) => dialog.accept());
    await page.goto(helpers.url + `#b=${code}&p=other,common@v1.2.3-rc.1`);
    await page.getByText('1 missing', { exact: true }).waitFor();
    await run(page, 1);
    assert.match(await page.textContent('.output'), /cannot open file: common/);
    assert.deepEqual(requests, []);
    await page.click('#packages');
    const row = pkgRow(page, 'common@v1.2.3-rc.1');
    await page.route(
      treeURL('common', 'v1.2.3-rc.1'),
      (route) => route.fulfill({ status: 403, headers: cors }),
      { times: 1 },
    );
    await page.route(
      'https://data.jsdelivr.com/v1/packages/gh/example/common@v1.2.3-rc.1?structure=flat',
      (route) => route.fulfill({ status: 404, headers: cors }),
    );
    await row.getByText('Replace').click();
    await page.locator('#package-status.failed').filter({ hasText: 'HTTP 403' }).waitFor();
    assert.equal(await page.textContent('#packages span'), '1 missing');
    await packageAction(page, 'common@v1.2.3-rc.1', 'Replace', 'Remove');
    await page.click('#close-packages');
    await run(page);
    assert.equal(await page.textContent('.output'), 'Hello\n');
  },
);

test(
  'Packages: explicit download, imports across Nim panes, cache and shared dependency removal',
  { skip: !nim },
  async (t) => {
    const ids = [...new Set([nim.id, packages.findLast((p) => p.engine === 'Nim').id])];
    const page = await open(t, '#v=' + ids.join(','));
    const requests = await mockPackages(page);
    const source = 'import greeting\necho hello()';
    await setSource(page, source);
    await run(page, 1);
    assert.deepEqual(requests, []); // imports and share links never trigger external requests
    await page.click('#packages');
    await page.fill('#package-search', 'ENGLISH');
    const greeting = pkgRow(page, 'greeting');
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    assert.equal(await page.textContent('#packages span'), '2');
    assert.deepEqual(
      requests.sort(),
      [
        registryURL,
        treeURL('demo'),
        treeURL('common'),
        rawURL('demo', 'lib/greeting.nimble'),
        rawURL('demo', 'lib/code/greeting.nim'),
        rawURL('demo', 'lib/code/greeting/main.nim'),
        rawURL('demo', 'lib/code/greeting/message.nim'),
        rawURL('demo', 'lib/code/greeting/suffix.nim'),
        rawURL('common', 'common.nim'),
      ].sort(),
    );
    await page.click('#close-packages');
    assert.equal(await page.locator('.state').first().textContent(), 'Outdated');
    await run(page);
    assert.deepEqual(
      await page.locator('.output').allTextContents(),
      ids.map(() => 'Hello 🌍\n'),
    );
    requests.length = 0;
    await page.reload();
    await page.waitForSelector('#run:enabled');
    await setSource(page, source);
    await run(page);
    assert.deepEqual(requests, []);
    await setSource(page, 'import greeting/main');
    await run(page, 1);
    assert.match(
      await page.locator('.output').first().textContent(),
      /packages\/greeting\/greeting\/main\.nim:1:/,
    );
    assert.ok(await page.isHidden('#diagnostic')); // not the editor's main.nim
    await setSource(page, source);
    await page.click('#packages');
    const other = pkgRow(page, 'other');
    await other.getByText('Download').click();
    await other.getByText('Remove').waitFor();
    await greeting.getByText('Remove').click();
    await greeting.getByText('Download').waitFor();
    assert.equal(await page.textContent('#packages span'), '2');
    assert.ok(await pkgRow(page, 'common').getByRole('button', { name: 'Required' }).isDisabled());
    assert.ok(!requests.includes(treeURL('common')));
    await other.getByText('Remove').click();
    await other.getByText('Download').waitFor();
    assert.ok(await page.isHidden('#packages span'));
    await page.click('#close-packages');
    await run(page, 1);
    assert.match(await page.locator('.output').first().textContent(), /cannot open file: greeting/);
  },
);

test(
  'Packages: Nimony shares transitive imports with Nim and keeps local modules distinct',
  { skip: !nimony },
  async (t) => {
    const ids = packages.filter((p) => p === nim || p.engine === 'Nimony').map((p) => p.id);
    const page = await open(t, '#v=' + ids.join(',') + '&p=greeting');
    const requests = await mockPackages(page);
    await setSource(
      page,
      'when defined(nimony): import std/syncio\nimport greeting, common\necho word, hello()',
    );
    await addFile(page, 'common', 'const word* = "local-"');
    await fileTab(page, 'main.nim').click();
    assert.deepEqual(requests, []);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.click('#packages');
    const row = pkgRow(page, 'greeting');
    await row.getByText('Download', { exact: true }).waitFor();
    assert.ok(
      await row.evaluate(
        (el) => el.getBoundingClientRect().bottom <= el.parentElement.getBoundingClientRect().bottom,
      ),
      'The requested package and its actions fit in the mobile list',
    );
    await packageAction(page, 'greeting', 'Download', 'Remove');
    assert.equal(await page.textContent('#packages span'), '2');
    await page.click('#close-packages');
    await page.setViewportSize({ width: 1280, height: 720 });
    requests.length = 0;
    await page.click('#run');
    await page
      .locator('.state')
      .filter({ hasText: /^Exit / })
      .nth(ids.length - 1)
      .waitFor({
        timeout: 15000 * ids.length,
      });
    assert.deepEqual(
      await page.locator('.output').allTextContents(),
      ids.map(() => 'local-Hello 🌍\n'),
    );
    await page.reload();
    await page.waitForSelector('#run:enabled');
    await setSource(page, 'import greeting/main');
    await run(page, 1);
    for (const output of await page.locator('.output').allTextContents())
      assert.match(output, /packages\/greeting\/greeting\/main\.nim:1:/);
    assert.ok(await page.isHidden('#diagnostic'));
    assert.deepEqual(requests, []);
  },
);

test('Packages: semicolons separate top-level Nimble declarations but not nested statements', async (t) => {
  const page = await open(t);
  const requests = await mockPackages(
    page,
    `let helper = proc() =
  echo "only if called"; requires "greeting"
let callback: proc() = helper; requires "common"; requires "sample"
let version = "0.1"; srcDir = "lib"
var inlineHelper = proc() = discard; srcDir = "tests"
when false: discard; requires "unsupported"
proc named() = discard; requires "unsupported"
task test, "not an install dependency":
  echo "test"; requires "unsupported"; srcDir = "tests"`,
  );
  await page.click('#packages');
  await pkgRow(page, 'other').getByText('Download').click();
  await page.locator('#package-transfer').waitFor({ state: 'hidden' });
  assert.equal(await page.textContent('#packages span'), '3', await page.textContent('#package-status'));
  assert.ok(requests.includes(treeURL('common')));
  assert.ok(requests.includes(treeURL('sample')));
  assert.ok(!requests.includes(treeURL('demo'))); // greeting is only referenced inside helper
  assert.ok(requests.includes(rawURL('other', 'lib/other.nim')));
  assert.ok(!requests.includes(rawURL('other', 'src/other.nim')));
});

test('Packages: reject unsupported Nimble values before downloading any sources or dependencies', async (t) => {
  for (const [field, manifest] of [
    ['requirement: oldName#v1.2.3', 'requires "common", "oldName#v1.2.3"'],
    ['requirement', String.raw`requires "common", "nim >= 2.0\x2ccommon#v1.2.3"`],
    ['requires', 'const suffix = "Lib"\nrequires "common" & suffix'],
    ['requires', 'requires "sample"; requires "common" & suffix'],
    ['requires', 'requires("sample", "common" &\n  "Lib")'],
    ['requires', 'requires "common", # not all arguments are literals\n         dependencyName'],
    ['srcDir', 'srcDir = "src" & "/nested"'],
    ['srcDir', 'srcDir = getSrcDir()'],
  ]) {
    const page = await open(t);
    const requests = await mockPackages(page, manifest);
    await page.click('#packages');
    await pkgRow(page, 'other').getByText('Download').click();
    await page.locator('#package-transfer').waitFor({ state: 'hidden' });
    assert.deepEqual(requests, [registryURL, treeURL('other'), rawURL('other', 'other.nimble')], manifest);
    assert.match(await page.textContent('#package-status'), new RegExp(`Unsupported Nimble ${field}`));
    assert.ok(await page.isHidden('#packages span'));
  }
});

test('Packages: retry registry, cancel or fail a transitive download without a partial install', async (t) => {
  const page = await open(t);
  await mockPackages(page);
  await page.route(registryURL, (route) => route.fulfill({ status: 503, headers: cors }), { times: 1 });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.click('#packages');
  await page.getByText('Retry', { exact: true }).click();
  assert.ok(await pkgRow(page, 'unsupported').getByRole('button').isDisabled());
  await page.fill('#package-search', 'greeting');
  const download = pkgRow(page, 'greeting').getByText('Download');
  const file = rawURL('common', 'common.nim');
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(
    file,
    async (route) => {
      await gate;
      await route.abort();
    },
    { times: 1 },
  );
  try {
    const fetching = page.waitForRequest(file);
    await download.click();
    await fetching;
    await page.click('#package-transfer button');
    await page.locator('#package-transfer').waitFor({ state: 'hidden' });
    assert.ok(await page.isHidden('#packages span'));
  } finally {
    release();
  }
  await page.route(file, (route) => route.fulfill({ status: 404, headers: cors }), { times: 1 });
  await download.click();
  await page.locator('#package-status').filter({ hasText: 'common: HTTP 404' }).waitFor();
  assert.ok(await page.isHidden('#packages span'));
  await page.reload();
  await page.waitForSelector('#run:enabled');
  assert.ok(await page.isHidden('#packages span'));
  await page.click('#packages');
  await download.click();
  await pkgRow(page, 'greeting').getByText('Remove').waitFor();
  assert.equal(await page.textContent('#packages span'), '2');
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
});

test('Packages: rate-limited GitHub falls back to verified CDN files, even without IndexedDB', async (t) => {
  const page = await open(t);
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
  await page.reload();
  await mockPackages(page);
  const body = 'const word* = "Hello"';
  const hash = createHash('sha256').update(body).digest('base64');
  await page.route(treeURL('common'), (route) => route.fulfill({ status: 403, headers: cors }));
  await page.route('https://data.jsdelivr.com/v1/packages/gh/example/common@HEAD?structure=flat', (route) =>
    route.fulfill({ headers: cors, json: { files: [{ name: '/common.nim', hash, size: body.length }] } }),
  );
  const file = 'https://cdn.jsdelivr.net/gh/example/common@HEAD/common.nim';
  await page.route(file, (route) => route.fulfill({ headers: cors, body }));
  await page.route(file, (route) => route.fulfill({ headers: cors, body: body.replace('Hello', 'wrong') }), {
    times: 1,
  });
  await page.click('#packages');
  await page.fill('#package-search', 'oldName');
  const row = pkgRow(page, 'common');
  await row.getByText('Download').click();
  await page.locator('#package-status').filter({ hasText: 'Checksum mismatch' }).waitFor();
  assert.ok(await page.isHidden('#packages span'));
  await row.getByText('Download').click();
  await row.getByText('Remove').waitFor();
  assert.match(await row.textContent(), /This tab only .*jsDelivr/);
  assert.match(await page.textContent('#package-manager'), /Storage unavailable/);
});

test(
  'Project: create, rename and delete; imports, undo and navigation across files',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#b=&v=' + nim.id);
    await setSource(page, 'import lib/greet\necho greeting()');
    await addFile(page, 'lib/greet', 'import word\nproc greeting*(): string = message');
    await addFile(page, 'text.nim', 'const message* = "Привет 🌎"');
    await page.click('#rename-file');
    for (const bad of [
      'main.nim',
      'lib/greet',
      '../unsafe.nim',
      '/tmp/bad.nim',
      'lib\\word.nim',
      'word.js',
    ]) {
      await page.fill('#file-name', bad);
      await page.click('#save-file');
      assert.ok(await page.isVisible('#file-error'));
      assert.ok(await page.isVisible('#file-dialog'));
    }
    await page.fill('#file-name', 'word');
    await page.click('#save-file');
    await run(page);
    assert.equal(await page.textContent('.output'), 'Привет 🌎\n');
    await fileTab(page, 'main.nim').click();
    assert.ok(await page.isHidden('#delete-file'));
    assert.ok(await page.isHidden('#rename-file'));
    assert.equal(await page.textContent('.state'), 'Exit 0');
    await fileTab(page, 'lib/greet.nim').click();
    await setSource(page, 'import word\nproc greeting*(): string = "😀" & missing');
    await page.locator('.state').filter({ hasText: 'Outdated' }).waitFor();
    await fileTab(page, 'main.nim').click();
    await run(page, 1);
    await fileTab(page, 'word.nim').click();
    await page.locator('button.issue').filter({ hasText: 'lib/greet.nim:2:' }).first().click();
    assert.equal(await page.textContent('#file-tabs [aria-pressed=true]'), 'lib/greet.nim');
    const cursor = await page.evaluate(() => document.querySelector('.CodeMirror').CodeMirror.getCursor());
    assert.deepEqual([cursor.line, cursor.ch], [1, 'proc greeting*(): string = "😀" & '.length]);
    await page.keyboard.press('Control+z');
    assert.equal(await source(page), 'import word\nproc greeting*(): string = message');
    await setSource(page, 'proc greeting*(): string =\n  doAssert false\n  return ""');
    await run(page, 1);
    await fileTab(page, 'main.nim').click();
    await page.locator('.stderr button.issue').click();
    assert.equal(await page.textContent('#file-tabs [aria-pressed=true]'), 'lib/greet.nim');
    await page.setViewportSize({ width: 320, height: 568 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth), 320);
    await page.waitForFunction(() => {
      const tabs = document.querySelector('#file-tabs').getBoundingClientRect();
      const active = document.querySelector('#file-tabs [aria-pressed=true]').getBoundingClientRect();
      return active.left >= tabs.left - 1 && active.right <= tabs.right + 1;
    });
    page.once('dialog', (d) => d.accept());
    await page.click('#delete-file');
    assert.equal(await fileTab(page, 'lib/greet.nim').count(), 0);
    assert.equal(await source(page), 'import lib/greet\necho greeting()');
    await run(page, 1);
    assert.match(await page.textContent('.output'), /cannot open file: lib\/greet/);
  },
);

test(
  'Project: Nim package examples replace only main.nim and leave missing dependencies offline',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#b=&flags=-d:debug&p=bigints');
    const requests = await mockPackages(page);
    await addFile(page, 'lib/helper', '# keep this module');
    await page.selectOption('#examples', 'bigints');
    assert.equal(await page.textContent('#file-tabs [aria-pressed=true]'), 'main.nim');
    assert.match(await source(page), /import pkg\/bigints/);
    assert.deepEqual(await page.locator('.compiler').evaluateAll((all) => all.map((el) => el.value)), [
      nim.id,
    ]);
    await fileTab(page, 'lib/helper.nim').click();
    assert.equal(await source(page), '# keep this module');
    await page.setViewportSize({ width: 320, height: 568 });
    assert.equal(await page.textContent('#packages span'), '1 missing');
    assert.ok(
      await page
        .locator('#source .toolbar > button')
        .evaluateAll((buttons) => buttons.every((el) => el.scrollWidth <= el.clientWidth)),
    );
    assert.deepEqual(requests, []);
  },
);

test(
  'Project: Share restores files, flags, output formats and explicit package requests in a fresh browser',
  { skip: !nim },
  async (t) => {
    const first = await open(t, `#v=${nim.id}&f=js&flags=-d:sharedProject`);
    await first.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await mockPackages(first);
    await first.click('#packages');
    const greeting = pkgRow(first, 'greeting');
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    await first.click('#close-packages');
    const main = 'import lib/example\necho greet()';
    const helper =
      'import greeting\nwhen not defined(sharedProject): {.error: "missing flag".}\nproc greet*(): string = hello() & " ✓"';
    await setSource(first, main);
    await addFile(first, 'lib/example.nim', helper);
    await addFile(first, 'Tools/Empty.nim', '');
    await run(first);
    await first.click('#share');
    await first.getByText('Link copied', { exact: true }).waitFor();
    const link = new URL(await first.evaluate(() => navigator.clipboard.readText()));
    const shared = await sharedProject(link);
    assert.deepEqual(shared.packages, ['greeting']);
    assert.deepEqual(shared.locks, {
      greeting: treeId,
      common: treeId,
    });
    assert.equal(shared.flags, '-d:sharedProject');
    assert.equal(shared.files.get('main.nim'), main);
    const page = await open(t, link.hash);
    assert.equal(await source(page), main);
    assert.equal(await page.inputValue('.format'), 'js');
    assert.equal(await page.inputValue('.compiler'), nim.id);
    assert.deepEqual(await page.locator('#file-tabs button').allTextContents(), [
      'main.nim',
      'lib/example.nim',
      'Tools/Empty.nim',
    ]);
    await fileTab(page, 'lib/example.nim').click();
    assert.equal(await source(page), helper);
    assert.equal(await page.textContent('#packages span'), '1 missing');
    assert.equal(
      await page.evaluate(
        () => performance.getEntriesByType('resource').filter((r) => r.name.startsWith('https:')).length,
      ),
      0,
    );
    await mockPackages(page);
    await page.click('#packages');
    const row = pkgRow(page, 'greeting');
    await row.getByText('Download').click();
    await row.getByText('Remove').waitFor();
    await page.click('#close-packages');
    await page.selectOption('.format', 'run');
    await run(page);
    assert.equal(await page.textContent('.output'), 'Hello 🌍 ✓\n');
    // Editing a hidden module is still a change even if main.nim matches.
    await setSource(page, '# draft');
    await fileTab(page, 'main.nim').click();
    const single = helpers.url + '#b=' + Buffer.from(main).toString('base64url');
    page.once('dialog', (d) => d.dismiss());
    await page.goto(single);
    await page.waitForURL(link.href);
    await fileTab(page, 'lib/example.nim').click();
    assert.equal(await source(page), '# draft');
    page.once('dialog', (d) => d.accept());
    await page.goto(single);
    await page.waitForFunction(() => document.querySelectorAll('#file-tabs button').length === 1);
    assert.equal(await source(page), main);
    assert.ok(await page.isHidden('#packages span'));
  },
);

test('Project: malformed links never replace a draft or trigger downloads', async (t) => {
  const page = await open(t, '#b=');
  await addFile(page, 'safe', 'echo "draft"');
  const prompts = [];
  const requests = [];
  page.on('request', (req) => requests.push(req.url()));
  page.on('dialog', (dialog) => {
    prompts.push(dialog.message());
    return dialog.dismiss();
  });
  for (const files of [
    [['../other.nim', '']],
    [['main.nim', '']],
    [
      ['a.nim', ''],
      ['a.nim', ''],
    ],
    [['a.nim', 1]],
    [['Unused.NIM', '']],
    [
      ['Tools/Valid.nim', ''],
      ['Tools/Unused.Nim', ''],
    ],
  ]) {
    await page.goto(helpers.url + '#b=&files=' + Buffer.from(JSON.stringify(files)).toString('base64url'));
    await page.waitForURL(helpers.url + '#b=');
    assert.equal(await source(page), 'echo "draft"');
  }
  for (const p of [
    'https://example.com/unsafe',
    'pkg@',
    'pkg@HEAD',
    'pkg@../1',
    'pkg@1%2F2',
    'pkg@1@2',
    'pkg@1,pkg@2',
    'pkg@1&p=pkg@2',
    'pkg@1..2',
    'pkg@' + '1'.repeat(129),
    Array(129).fill('pkg').join(','),
  ]) {
    await page.goto(helpers.url + '#b=&p=' + p);
    await page.waitForURL(helpers.url + '#b=');
    assert.equal(await source(page), 'echo "draft"');
  }
  const pins = Buffer.from(JSON.stringify({ pkg: 'cdn-' + 'a'.repeat(64) })).toString('base64url');
  for (const hash of [
    `v=2.4.4&r=${pins}`,
    `p=pkg&r=${pins}&r=${pins}`,
    `p=pkg@v1&r=${pins}`,
    'b=ZWNobyA0Mg&v=2.4.4&f=&f=js',
    'b=ZWNobyA0Mg&p=kit&v=2.4.4&o=' + Buffer.from('[null]').toString('base64url'),
  ]) {
    await page.goto(helpers.url + '#' + hash);
    await page.waitForURL(helpers.url + '#b=');
    assert.equal(await source(page), 'echo "draft"');
  }
  assert.deepEqual(prompts, []); // invalid links must not even offer to discard the draft
  assert.deepEqual(requests, []);
});

test('Packages: pkg/ never resolves to a same-named local module', { skip: !nim }, async (t) => {
  const ids = [...new Set([nim.id, packages.findLast((p) => p.engine === 'Nim').id])];
  const page = await open(t, '#v=' + ids.join(','));
  await mockPackages(page);
  await setSource(page, 'import pkg/sample\necho who');
  await addFile(page, 'sample', 'const who* = "project"');
  await run(page, 1);
  for (const output of await page.locator('.output').allTextContents())
    assert.match(output, /cannot open file: pkg\/sample/);
  await page.click('#packages');
  const sample = pkgRow(page, 'sample');
  await sample.getByText('Download').click();
  await sample.getByText('Remove').waitFor();
  await page.click('#close-packages');
  await run(page);
  assert.deepEqual(
    await page.locator('.output').allTextContents(),
    ids.map(() => 'package\n'),
  );
  await fileTab(page, 'main.nim').click();
  await setSource(page, 'import sample, lib/nested\necho who, ":", nestedWho()');
  await addFile(page, 'lib/nested', 'import sample\nproc nestedWho*(): string = who');
  await run(page);
  assert.deepEqual(
    await page.locator('.output').allTextContents(),
    ids.map(() => 'project:project\n'),
  );
});

test(
  'runtime navigation skips the /tmp/ component inside an installed package path',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await mockPackages(page);
    await page.click('#packages');
    const sample = pkgRow(page, 'sample');
    await sample.getByText('Download').click();
    await sample.getByText('Remove').waitFor();
    await page.click('#close-packages');
    await setSource(page, 'import lib/foo\nrun()');
    await addFile(page, 'lib/foo', 'import pkg/tmp/other\nproc run*() =\n  doBad()');
    await addFile(page, 'other', '# same basename\n# not in the stack');
    await run(page, 1);
    assert.match(await page.textContent('.stderr'), /\/packages\/sample\/tmp\/other\.nim\(2\)/);
    assert.deepEqual(await page.locator('.stderr button.issue').allTextContents(), ['/tmp/lib/foo.nim(3)']);
    await page.click('.stderr button.issue');
    assert.equal(await page.textContent('#file-tabs [aria-pressed=true]'), 'lib/foo.nim');
  },
);

// Separate pages share an origin and IndexedDB but not the manager's in-memory
// snapshot. Have the browser open a fresh tab to verify the committed graph.
async function packageTab(first) {
  const page = await first.context().newPage();
  await mockPackages(page);
  // Inspect the installed graph, independently of the last autosaved project.
  await page.goto(helpers.url + '#v=' + packages[0].id);
  await page.click('#packages');
  // Installed rows can appear before the registry finishes loading.
  await pkgRow(page, 'unsupported').waitFor();
  return page;
}

async function packageAction(page, name, action, expected) {
  const row = pkgRow(page, name);
  await row.getByRole('button', { name: action, exact: true }).click();
  await row.getByRole('button', { name: expected, exact: true }).waitFor();
}

test(
  'Packages: a shared root survives removing the package that downloaded it',
  { skip: !nim },
  async (t) => {
    const first = await open(t, '#v=' + nim.id);
    await first.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await mockPackages(first);
    await first.click('#packages');
    await packageAction(first, 'common', 'Download', 'Remove');
    await packageAction(first, 'other', 'Download', 'Remove'); // requires common
    await first.click('#close-packages');
    await setSource(first, 'import pkg/common\necho word');
    await first.click('#share');
    await first.getByText('Link copied', { exact: true }).waitFor();
    const link = new URL(await first.evaluate(() => navigator.clipboard.readText()));
    assert.deepEqual((await sharedProject(link)).packages, ['common', 'other']);

    const page = await open(t, link.hash);
    const requests = await mockPackages(page);
    await page.click('#packages');
    await packageAction(page, 'other', 'Download', 'Remove');
    assert.equal(await page.textContent('#packages span'), '2');
    await packageAction(page, 'other', 'Remove', 'Download');
    assert.equal(await page.textContent('#packages span'), '1');
    assert.ok(await pkgRow(page, 'common').getByText('Remove').isVisible());
    assert.equal(requests.filter((url) => url === treeURL('common', treeId)).length, 1);
    await page.click('#close-packages');
    await run(page);
    assert.equal(await page.textContent('.output'), 'Hello\n');
    const fresh = await packageTab(page);
    assert.match(await pkgRow(fresh, 'common').textContent(), /Installed/);
    assert.ok(await pkgRow(fresh, 'other').getByText('Download').isVisible());
    await packageAction(fresh, 'sample', 'Download', 'Remove');
    await packageAction(fresh, 'sample', 'Remove', 'Download');

    // Reopen the remaining project from disk, not from either tab's snapshot.
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const retained = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.deepEqual((await sharedProject(retained)).packages, ['common']);
    const reopened = await page.context().newPage();
    await reopened.goto(retained.href);
    await reopened.waitForSelector('#run:enabled');
    assert.equal(await reopened.textContent('#packages span'), '1');
    await run(reopened);
    assert.equal(await reopened.textContent('.output'), 'Hello\n');
    assert.ok(await pkgRow(fresh, 'common').getByText('Remove').isVisible());
  },
);

test('Packages: stale tabs merge installs and collect shared dependencies only after the last removal', async (t) => {
  const a = await open(t);
  await mockPackages(a);
  await a.click('#packages');
  const b = await packageTab(a);
  await packageAction(a, 'greeting', 'Download', 'Remove');
  await packageAction(b, 'other', 'Download', 'Remove');
  const c = await packageTab(a);
  assert.equal(await c.textContent('#packages span'), '3');
  assert.match(await pkgRow(c, 'common').textContent(), /Required by greeting, other/);

  // A doesn't know about other yet, and C still thinks greeting is installed.
  await packageAction(a, 'greeting', 'Remove', 'Download');
  const d = await packageTab(a);
  assert.equal(await d.textContent('#packages span'), '2');
  assert.match(await pkgRow(d, 'common').textContent(), /Required by other/);
  await packageAction(c, 'other', 'Remove', 'Download');
  const e = await packageTab(a);
  assert.ok(await e.isHidden('#packages span'));
  assert.match(await e.textContent('#package-status'), /^0 installed/);
});

test('Packages: an unrelated removal in a stale tab cannot restore dropped direct ownership', async (t) => {
  const a = await open(t);
  await mockPackages(a);
  await a.click('#packages');
  await packageAction(a, 'common', 'Download', 'Remove');
  await packageAction(a, 'other', 'Download', 'Remove');
  await packageAction(a, 'sample', 'Download', 'Remove');
  const b = await packageTab(a);
  await packageAction(a, 'common', 'Remove', 'Required'); // still needed by other
  await packageAction(b, 'sample', 'Remove', 'Download'); // B still selects common
  await packageAction(a, 'other', 'Remove', 'Download');
  const fresh = await packageTab(a);
  assert.match(await fresh.textContent('#package-status'), /^0 installed/);
});

test('Packages: another tab installing a direct dependency wins over a stale transitive download', async (t) => {
  const a = await open(t);
  await mockPackages(a);
  await a.click('#packages');
  const b = await packageTab(a);
  await packageAction(a, 'common', 'Download', 'Remove');
  await packageAction(b, 'greeting', 'Download', 'Remove');
  await packageAction(b, 'greeting', 'Remove', 'Download');
  const c = await packageTab(a);
  assert.equal(await c.textContent('#packages span'), '1');
  assert.ok(await pkgRow(c, 'common').getByText('Remove').isVisible());
});

test('Packages: a version downloaded by another tab needs explicit replacement', async (t) => {
  const first = await open(t, '#b=&p=common@v1.2.3-rc.1');
  await mockPackages(first);
  await first.click('#packages');
  const second = await packageTab(first);
  await packageAction(second, 'common', 'Download', 'Remove');
  await packageAction(first, 'common@v1.2.3-rc.1', 'Download', 'Replace');
  assert.equal(await first.textContent('#packages span'), '1 missing');
  const fresh = await packageTab(first);
  assert.ok(await pkgRow(fresh, 'common').getByText('Remove').isVisible());
  await packageAction(first, 'common@v1.2.3-rc.1', 'Replace', 'Remove');
  await pkgRow(second, 'common').getByText('Remove').click();
  await second
    .locator('#package-status.failed')
    .filter({ hasText: 'common changed in another tab' })
    .waitFor();
  const after = await packageTab(first);
  assert.ok(await pkgRow(after, 'common@v1.2.3-rc.1').getByText('Remove').isVisible());
});

test('Packages: retry fetches a dependency removed by a different tab during download', async (t) => {
  const a = await open(t);
  await mockPackages(a);
  await a.click('#packages');
  await packageAction(a, 'common', 'Download', 'Remove');
  const b = await packageTab(a);
  await b.route(
    treeURL('other'),
    async (route) => {
      await packageAction(a, 'common', 'Remove', 'Download');
      await route.fallback();
    },
    { times: 1 },
  );
  await pkgRow(b, 'other').getByText('Download').click();
  await b.locator('#package-status.failed').filter({ hasText: 'common was removed' }).waitFor();
  const fresh = await packageTab(a);
  assert.ok(await fresh.isHidden('#packages span'));
  await packageAction(b, 'other', 'Download', 'Remove');
  const after = await packageTab(a);
  assert.equal(await after.textContent('#packages span'), '2');
  assert.match(await pkgRow(after, 'common').textContent(), /Required by other/);
});

test('Packages: recheck the combined storage limit before committing in a stale tab', async (t) => {
  const page = await open(t);
  await mockPackages(page);
  await page.click('#packages');
  const other = await packageTab(page);
  // Fill the cache after both tabs opened without making 128 fixture downloads.
  await other.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('nimplay-packages');
        req.onsuccess = () => {
          const tx = req.result.transaction('sources', 'readwrite');
          const graph = new Map();
          for (let i = 0; i < 128; i++) {
            const name = 'installed' + i;
            graph.set(name, { name, direct: true, dependencies: [], files: [], size: 0 });
          }
          tx.objectStore('sources').put(graph, 'installed');
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
          tx.onabort = reject;
        };
        req.onerror = reject;
      }),
  );
  await pkgRow(page, 'sample').getByText('Download').click();
  await page.locator('#package-status.failed').filter({ hasText: 'Package limit' }).waitFor();
  assert.ok(await pkgRow(page, 'sample').getByText('Download').isVisible());
  const fresh = await packageTab(page);
  assert.equal(await fresh.textContent('#packages span'), '128');
  assert.ok(await pkgRow(fresh, 'sample').getByText('Download').isVisible());
});

async function abortNextPackageWrite(page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const result = put.apply(this, args);
      if (this.name === 'sources') {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return result;
    };
  });
}

test('Packages: reuse tab-only dependencies without persisting an incomplete graph', async (t) => {
  const page = await open(t);
  const requests = await mockPackages(page);
  await page.click('#packages');
  await abortNextPackageWrite(page);
  await packageAction(page, 'common', 'Download', 'Remove');
  assert.match(await pkgRow(page, 'common').textContent(), /This tab only/);
  await page.route(treeURL('common'), (route) => {
    requests.push(route.request().url());
    return route.fulfill({ status: 503, headers: cors });
  });
  await packageAction(page, 'other', 'Download', 'Remove');
  assert.equal(requests.filter((url) => url === treeURL('common')).length, 1);
  assert.match(await pkgRow(page, 'other').textContent(), /This tab only/);
  assert.match(await pkgRow(page, 'common').textContent(), /Required by other/);
  // Recovered storage can persist an independent installation, but neither
  // the tab-only dependency nor its dependent should leak into IndexedDB.
  await packageAction(page, 'sample', 'Download', 'Remove');
  const fresh = await packageTab(page);
  assert.match(await fresh.textContent('#package-status'), /^1 installed/);
  assert.ok(await pkgRow(fresh, 'sample').getByText('Remove').isVisible());
  await packageAction(page, 'other', 'Remove', 'Download');
  assert.ok(await pkgRow(page, 'common').getByText('Remove').isVisible());
});

test('Packages: failed removal keeps the persisted graph and offers retry after a tab-only install', async (t) => {
  const page = await open(t);
  await mockPackages(page);
  await page.click('#packages');
  await packageAction(page, 'greeting', 'Download', 'Remove');
  await abortNextPackageWrite(page);
  await packageAction(page, 'sample', 'Download', 'Remove');
  assert.match(await pkgRow(page, 'sample').textContent(), /This tab only/);
  await abortNextPackageWrite(page);
  await packageAction(page, 'greeting', 'Remove', 'Retry removal');
  assert.match(await page.textContent('#package-status'), /Could not remove greeting/);
  assert.equal(await page.textContent('#packages span'), '3');
  assert.match(await pkgRow(page, 'greeting').textContent(), /Installed/);
  const fresh = await packageTab(page);
  assert.equal(await fresh.textContent('#packages span'), '2');
  await packageAction(page, 'greeting', 'Retry removal', 'Download');
  assert.equal(await page.textContent('#packages span'), '1');
  const after = await packageTab(page);
  assert.ok(await after.isHidden('#packages span'));
});

test('generation only fetches the frontend, then Run adds the shared SDK', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id + '&f=c');
  const requested = trackPackageDownloads(page);
  const frontend = runFiles(nim).filter((name) => !nim.files[name].folder);
  const size = frontend.reduce((bytes, name) => bytes + nim.files[name].size, 0);
  assert.match(await page.textContent('#run span'), new RegExp(mb(size)));
  for (const format of ['check', 'c', 'cpp', 'js', 'nif'].filter((f) => nim.formats.includes(f))) {
    await page.selectOption('.format', format);
    await run(page);
  }
  assert.deepEqual(requested.sort(), frontend);
  assert.deepEqual(await compilerFiles(page), frontend);
  await page.selectOption('.format', 'run');
  await run(page);
  assert.deepEqual(requested.sort(), runFiles(nim));
});

test('Run verifies every listed file in a catalog predating the library index', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id);
  const entry = structuredClone(nim);
  delete entry.files['stdlib.json'];
  await page.route('**/compilers/index.json', (route) => route.fulfill({ json: [entry] }));
  await page.reload();
  await page.waitForSelector('#run:enabled');
  await run(page);
  await page.click('#manage');
  assert.match(await page.locator('#inventory .entry').first().innerText(), /Downloaded/);
});

test(
  'Run skips a stalled library index on first use and after reload',
  { skip: !nim?.files['stdlib.json'] },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const requested = trackPackageDownloads(page);
    await page.route('**/stdlib.json?*', () => {
      // Leave the request pending if Run ever starts it.
    });
    await run(page);
    assert.deepEqual(requested.sort(), runFiles(nim));
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.equal(await page.textContent('#run span'), 'Run');
    requested.length = 0;
    await run(page);
    assert.deepEqual(requested, []);
  },
);

test(
  'Run skips a damaged library index while installation and Verify require it',
  { skip: !nim?.files['stdlib.json'] },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const index = '**/stdlib.json?*';
    await page.route(index, (route) => route.fulfill({ status: 503 }));
    await run(page);
    await page.click('#manage');
    const row = page.locator('#inventory .entry').first();
    assert.match(await row.textContent(), /Library index missing/);
    const requested = trackPackageDownloads(page);
    await row.getByText('Download', { exact: true }).click();
    await row.getByText(/stdlib.json: HTTP 503/).waitFor();
    await page.unroute(index);
    await row.getByText('Retry', { exact: true }).click();
    await row.getByText(/^Downloaded/).waitFor();
    assert.deepEqual(requested, ['stdlib.json', 'stdlib.json']);
    await page.click('#dismiss');
    await corruptFile(page, 'stdlib.json');
    await page.reload();
    await page.waitForSelector('#run:enabled');
    requested.length = 0;
    await page.route(index, (route) => route.fulfill({ body: Buffer.alloc(nim.files['stdlib.json'].size) }), {
      times: 1,
    });
    await setSource(page, 'echo 42');
    await run(page);
    assert.equal(await page.textContent('.output'), '42\n');
    await page.click('#manage');
    assert.deepEqual(requested, []);
    await row.getByText('Verify', { exact: true }).click();
    await row.getByText(/Checksum mismatch: stdlib.json/).waitFor();
    await row.getByText('Retry', { exact: true }).click();
    await row.getByText(/^Downloaded/).waitFor();
    assert.deepEqual(requested, ['stdlib.json', 'stdlib.json']);
  },
);

test(
  'duplicate panes share downloads and preserve independent and inherited flags',
  { skip: !nim },
  async (t) => {
    const page = await open(t, '#v=' + nim.id + '&flags=-d:global', { memory: 8 });
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    const requested = trackPackageDownloads(page);
    await setSource(page, 'echo defined(global), " ", defined(local)');
    await page.click('.duplicate');
    await page.locator('.pane-flags').last().click();
    await page.fill('#compiler-flags', '-d:local');
    await page.click('#apply-flags');
    await page.locator('.duplicate').last().click();
    await page.locator('.pane-flags').last().click();
    assert.equal(await page.inputValue('#compiler-flags'), '-d:local');
    await page.uncheck('#inherit');
    await page.click('#apply-flags');
    await run(page);
    const expected = ['true false\n', 'true true\n', 'false true\n'];
    assert.deepEqual(await page.locator('.output').allTextContents(), expected);
    assert.deepEqual(requested.sort(), runFiles(nim));
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const other = await open(t, new URL(link).hash);
    await run(other);
    assert.deepEqual(await other.locator('.output').allTextContents(), expected);
    await other.click('#flags');
    await other.fill('#compiler-flags', '');
    await other.click('#apply-flags');
    await other.locator('.state').first().filter({ hasText: 'Outdated' }).waitFor();
    assert.equal(await other.locator('.state').last().textContent(), 'Exit 0');
  },
);

test('a duplicate can finish a shared download after the first pane stops', { skip: !nim }, async (t) => {
  const page = await open(t, '#v=' + nim.id + ',' + nim.id + '&f=c,c', { memory: 8 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route('**/nim.wasm?*', async (route) => {
    await gate;
    await route.continue();
  });
  await page.click('#run');
  try {
    await page.locator('article progress:visible').nth(1).waitFor();
    await page.locator('.single').first().click();
  } finally {
    release();
  }
  await page.locator('.state').last().filter({ hasText: 'Exit 0' }).waitFor();
  assert.equal(await page.locator('.output').first().textContent(), '');
  assert.match(await page.locator('.output').last().textContent(), /#define NIM_INTBITS/);
});

test(
  'partial tab-only frontends can be removed or completed by a shared SDK',
  { skip: versions.length < 2 },
  async (t) => {
    const page = await open(t, '#v=' + versions[0] + '&f=c');
    await page.evaluate(() => {
      Cache.prototype.keys = async () => {
        throw Error('Unavailable');
      };
    });
    await run(page);
    await page.click('#manage');
    const row = page.locator('#inventory .entry').first();
    await row.getByText(/Partial.*This tab only/).waitFor();
    await row.getByText('Remove', { exact: true }).click();
    await row.getByText(/^Not downloaded/).waitFor();
    await page.click('#dismiss');
    await run(page);
    await page.click('#manage');
    const second = page.locator('#inventory .entry').nth(1);
    await second.getByText('Download', { exact: true }).click();
    await second.getByText(/^This tab only/).waitFor();
    const requested = trackPackageDownloads(page);
    await row.getByText('Download', { exact: true }).click();
    await row.getByText(/^This tab only/).waitFor();
    assert.deepEqual(requested, ['stdlib.json']);
  },
);

test(
  'flags: restored layouts stay shareable and outdated fixes cannot edit a module',
  { skip: !nim || !nimony },
  async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    await page.click('.pane-flags');
    await page.fill('#compiler-flags', '-d:one');
    await page.click('#apply-flags');
    await page.selectOption('#examples', 'expressions');
    await page.click('#flags');
    await page.fill('#compiler-flags', '-d:' + 'a'.repeat(505));
    await page.click('#apply-flags');
    assert.match(await page.textContent('#flag-error'), /512/);
    await page.click('#cancel-flags');
    await page.selectOption('#examples', 'typo');
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    page.on('dialog', (d) => d.dismiss());
    await page.goto(link);
    await page.waitForURL(link);
    await run(page, 1);
    await page.click('.pane-flags');
    await page.fill('#compiler-flags', '-d:other');
    await page.click('#apply-flags');
    await page.locator('.state').filter({ hasText: 'Outdated' }).waitFor();
    assert.ok(await page.locator('.issue').first().isDisabled());
    assert.ok(await page.isHidden('#diagnostic'));
  },
);

require('./runtime.cjs')(helpers);
require('./explorers.cjs')(helpers);
require('./formatter.cjs')(helpers);
require('./projects.cjs')(helpers);
require('./locks.cjs')(helpers);
require('./examples.cjs')(helpers);
require('./diff.cjs')(helpers);
require('./regression.cjs')(helpers);
require('./navigation.cjs')(helpers);
require('./commands.cjs')(helpers);
require('./offline.cjs')(helpers);
require('./development.cjs')(helpers);
require('./linux.cjs')({ ...helpers, corruptFile, trackPackageDownloads, denyNextCompilerLock });
require('./package-resources.cjs')(helpers);
require('./nimony-packages.cjs')(helpers);
if (process.env.NIMPLAY_LIVE_PACKAGES === '1') require('./live-packages.cjs')(helpers);
