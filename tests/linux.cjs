module.exports = ({
  test,
  assert,
  open,
  run,
  source,
  setSource,
  packages,
  wasiPaths,
  nimony,
  corruptFile,
  trackPackageDownloads,
  denyNextCompilerLock,
}) => {
  const nim = packages.find((p) => p.linux && p.id === '2.4.4');
  if (!nim) return;

  test('Linux: switching through WASI remembers display and audio only in that pane', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.getByLabel('SDL2 / SDL3 / X11').check();
    await page.getByLabel('ALSA audio').check();
    await page.selectOption('.runtime', 'wasi');
    await page.getByRole('button', { name: 'Duplicate pane' }).click();
    for (const runtime of await page.locator('.runtime').all()) await runtime.selectOption('linux');
    const boxes = page.locator('.linux-options input');
    assert.deepEqual(await boxes.evaluateAll((nodes) => nodes.map((node) => node.checked)), [
      true,
      true,
      false,
      false,
    ]);
  });

  test('Linux: switching compilers remembers display and audio in the same pane', async (t) => {
    if (!nimony) return t.skip('requires Nimony');
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.getByLabel('SDL2 / SDL3 / X11').check();
    await page.getByLabel('ALSA audio').check();
    await page.selectOption('.compiler', nimony.id);
    await page.selectOption('.compiler', nim.id);
    await page.selectOption('.runtime', 'linux');
    assert.ok(await page.getByLabel('SDL2 / SDL3 / X11').isChecked());
    assert.ok(await page.getByLabel('ALSA audio').isChecked());
  });

  test('Linux: Duplicate preserves an explicit mode even on an unsupported compiler', async (t) => {
    if (!packages.some((c) => c.id === '2.2.16')) return t.skip('requires Nim 2.2.16');
    const options = [{ linux: { mode: 'threads', display: true, audio: false } }];
    const page = await open(
      t,
      '#b=&v=2.2.16&o=' + Buffer.from(JSON.stringify(options)).toString('base64url'),
    );
    await page.getByRole('button', { name: 'Duplicate pane' }).click();
    const modes = page.getByRole('combobox', { name: 'Linux CPU and threads' });
    await modes.nth(1).waitFor();
    assert.deepEqual(await modes.evaluateAll((nodes) => nodes.map((node) => node.value)), [
      'threads',
      'threads',
    ]);
  });

  test('Linux: the manager links to packaged notices and corresponding source', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.click('#manage');
    const link = page.getByRole('link', { name: 'Linux licenses and source' });
    await link.waitFor();
    await page.goto(new URL(await link.getAttribute('href'), page.url()).href);
    const notices = await page.request.get(new URL('THIRD-PARTY-NOTICES.txt', page.url()).href);
    assert.ok(notices.ok());
    const text = await notices.text();
    const section = (name) => text.split(`=== ${name}@`)[1]?.split('\n=== ')[0];
    assert.match(section('libbsd'), /Redistribution and use in source and binary forms/i);
    assert.match(section('libx11'), /Permission is hereby granted/i);
    assert.match(section('alsa-lib'), /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/);
    for (const lib of ['sdl3', 'sdl3_ttf', 'sdl3_image']) {
      assert.match(section(lib), /Permission is granted to anyone/i);
    }
    const pins = await page.request.get(new URL('linux.sha256', page.url()).href);
    assert.ok(pins.ok());
    for (const [, file] of (await pins.text()).matchAll(/\/([^/\s]+\.apk)$/gm)) {
      assert.ok(text.includes('\n' + file + '\n'), file);
    }
    const downloads = await page.locator('a[download]').evaluateAll((nodes) => nodes.map((a) => a.href));
    const base = new URL('.', downloads[0]).href;
    const repo = process.env.GITHUB_REPOSITORY || 'gabbhack/nimplay';
    assert.equal(new URL(base).origin, 'https://github.com');
    assert.ok(new URL(base).pathname.startsWith('/' + repo + '/releases/download/'));
    assert.match(base, /\/linux-sources-[a-f0-9]{64}\/$/);
    const links = downloads.map((href) => {
      assert.equal(new URL('.', href).href, base);
      return href.slice(base.length);
    });
    assert.ok(links.includes('SHA256SUMS'));
    const kernel = links.filter((name) => name.startsWith('linux-'));
    assert.equal(kernel.length, 1);
    assert.match(kernel[0], /^linux-[\d.]+\.tar\.xz$/);
    const local = await page.request.get(new URL('sources/SHA256SUMS', page.url()).href);
    assert.equal(local.status(), 404);
    assert.ok(links.some((name) => /^aports-[a-f0-9]{40}\.tar\.gz$/.test(name)));
    assert.ok(links.some((name) => /^aports-[a-f0-9]{40}-main-busybox\.tar\.gz$/.test(name)));
    for (const component of ['alsa-lib', 'tcc', 'busybox', 'unkernel', 'wland']) {
      assert.ok(
        links.some((name) => name.startsWith(component + '-')),
        component,
      );
    }
  });

  test('Linux: mixed targets share the frontend and survive sharing and format changes', async (t) => {
    const page = await open(t);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    const requests = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));
    await page.selectOption('#examples', 'linux-layout');
    const targets = page.locator('.runtime');
    assert.deepEqual(await targets.evaluateAll((all) => all.map((el) => el.value)), ['wasi', 'linux']);
    assert.deepEqual(
      requests.filter((path) => path.includes('/artifacts/')),
      [],
    );
    await run(page);
    assert.deepEqual(await page.locator('.result').allTextContents(), [
      'wasm32: 32-bit int\n',
      'arm64: 64-bit int\n',
    ]);
    assert.equal(await page.locator('.download-wasm').count(), 1);
    for (const [name, meta] of Object.entries(nim.files)) {
      assert.equal(
        requests.filter((p) => p === `/artifacts/sha256/${meta.sha256}/${name}`).length,
        name === 'stdlib.json' ? 0 : 1,
        name,
      );
    }
    for (const [name, meta] of Object.entries(nim.linux)) {
      assert.equal(
        requests.includes('/artifacts/sha256/' + meta.sha256 + '/' + name),
        meta.layer === 'core',
        name,
      );
    }
    assert.ok(!requests.some((p) => p.includes('/sources/') || p.includes('NOTICES')));
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    await page.goto('about:blank');
    await page.goto(link);
    await targets.last().waitFor();
    assert.deepEqual(await targets.evaluateAll((all) => all.map((el) => el.value)), ['wasi', 'linux']);
    const formats = page.locator('.format');
    await formats.last().selectOption('wasm');
    assert.ok(await targets.last().isHidden());
    await formats.last().selectOption('run');
    assert.equal(await targets.last().inputValue(), 'linux');
  });

  test('Linux: Compare in C view does not copy Linux options into Nimony', { skip: !nimony }, async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.selectOption('.format', 'c');
    await page.click('#compare');
    assert.equal(await page.locator('.compiler').last().inputValue(), nimony.id);
    await page.locator('.format').last().selectOption('run');
    assert.equal(await page.locator('.runtime').last().inputValue(), 'wasi');
    await page.locator('.single').last().click();
    await page.locator('.state').last().filter({ hasText: 'Exit 0' }).waitFor();
    await page.locator('.format').first().selectOption('run');
    assert.equal(await page.locator('.runtime').first().inputValue(), 'linux');
  });

  test('Linux: WASI quick example temporarily replaces the runtime and restores its options', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.selectOption('.linux-options select', 'threads');
    const display = page.locator('.linux-options input').first();
    await display.check();
    await page.selectOption('#examples', 'wasm');
    assert.equal(await page.inputValue('.runtime'), 'wasi');
    await run(page);
    assert.match(await page.textContent('.result'), /^Target: wasm32/);
    await page.selectOption('#examples', 'squares');
    assert.equal(await page.inputValue('.runtime'), 'linux');
    assert.equal(await page.inputValue('.linux-options select'), 'threads');
    assert.ok(await display.isChecked());
  });

  test('Linux: Retry belongs only to the failed layer and does not download WASI', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.click('.duplicate');
    await page.locator('.linux-options').last().locator('input').first().check();
    const errors = page.locator('.load-error');
    for (const [i, file] of ['kernel.gz', 'display.tar.gz'].entries()) {
      await page.route(`**/${file}`, (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.locator('.single').nth(i).click();
      await errors.nth(i).getByText(`${file}: HTTP 503`).waitFor();
    }
    await page.click('#manage');
    const rows = page.locator('#inventory .entry');
    const core = rows.filter({ hasText: 'Linux ARM64' });
    const display = rows.filter({ hasText: 'Linux · SDL2' });
    assert.equal(await rows.getByText('Retry', { exact: true }).count(), 2);
    assert.doesNotMatch(await rows.first().innerText(), /503|Retry/);
    assert.match(await core.innerText(), /kernel.gz: HTTP 503/);
    assert.match(await display.innerText(), /display.tar.gz: HTTP 503/);
    const requested = trackPackageDownloads(page);
    await core.getByText('Retry').click();
    await core.getByText(/Downloaded/).waitFor();
    assert.deepEqual(
      requested.sort(),
      Object.keys(nim.linux)
        .filter((f) => nim.linux[f].layer === 'core')
        .sort(),
    );
    assert.equal(await errors.first().textContent(), '');
    assert.match(await errors.last().textContent(), /display.tar.gz: HTTP 503/);
    await display.getByText('Retry').click();
    await display.getByText(/Downloaded/).waitFor();
    assert.equal(await errors.last().textContent(), '');
  });

  for (const [file, status] of [
    ['kernel.gz', 'Downloaded'],
    ['nim.wasm', 'Partial'],
  ]) {
    test(`Linux: another pane repairs ${file} without reviving Retry on removal`, async (t) => {
      const page = await open(t, '#v=' + nim.id);
      await page.selectOption('.runtime', 'linux');
      await page.click('.duplicate');
      await page.route(`**/${file}`, (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.locator('.single').first().click();
      const error = page.locator('.load-error').first();
      await error.getByText(`${file}: HTTP 503`).waitFor();
      await page.locator('.single').last().click();
      await page.locator('.state').last().filter({ hasText: 'Exit 0' }).waitFor();
      await page.click('#manage');
      const rows = page.locator('#inventory .entry');
      const row = file === 'kernel.gz' ? rows.filter({ hasText: 'Linux ARM64' }) : rows.first();
      assert.match(await row.innerText(), new RegExp(status));
      assert.doesNotMatch(await row.innerText(), /503|Retry/);
      if (file === 'nim.wasm') {
        // Download now installs the missing SDK and library index.
        const requested = trackPackageDownloads(page);
        await row.getByText('Download', { exact: true }).click();
        await row.getByText(/Downloaded/).waitFor();
        assert.deepEqual(
          requested.sort(),
          Object.keys(nim.files)
            .filter((f) => nim.files[f].folder || f === 'stdlib.json')
            .sort(),
        );
      }
      const remove = row.getByText('Remove', { exact: true });
      await remove.click();
      await remove.waitFor({ state: 'hidden' });
      assert.match(await row.innerText(), /Not downloaded/);
      assert.doesNotMatch(await row.innerText(), /503|Retry/);
      assert.equal(await error.textContent(), `${file}: HTTP 503`);
    });
  }

  test('Linux: loading the frontend does not resolve a failed WASI component', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.click('.duplicate');
    await page.locator('.runtime').last().selectOption('linux');
    await page.route('**/clang.wasm.gz', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.locator('.single').first().click();
    const error = page.locator('.load-error').first();
    await error.getByText('clang.wasm.gz: HTTP 503').waitFor();
    await page.locator('.single').last().click();
    await page.locator('.state').last().filter({ hasText: 'Exit 0' }).waitFor();
    await page.click('#manage');
    const row = page.locator('#inventory .entry').first();
    assert.match(await row.innerText(), /clang\.wasm\.gz: HTTP 503/);
    assert.match(await row.innerText(), /Retry/);
    await row.getByText('Remove', { exact: true }).click();
    await row.getByText(/Not downloaded/).waitFor();
    assert.doesNotMatch(await row.innerText(), /503|Retry/);
    assert.equal(await error.textContent(), 'clang.wasm.gz: HTTP 503');
  });

  test('Linux: retrying the frontend does not install the WASI SDK', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.route('**/nim.wasm', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.click('#run');
    await page.locator('.load-error').getByText('nim.wasm: HTTP 503').waitFor();
    await page.click('#manage');
    const rows = page.locator('#inventory .entry');
    assert.equal(await rows.getByText('Retry', { exact: true }).count(), 1);
    const requested = trackPackageDownloads(page);
    await rows.first().getByText('Retry', { exact: true }).click();
    await rows.first().getByText('Remove', { exact: true }).waitFor();
    assert.deepEqual(
      requested.sort(),
      Object.keys(nim.files)
        .filter((f) => !nim.files[f].folder && f !== 'stdlib.json')
        .sort(),
    );
    assert.match(await rows.first().innerText(), /Partial/);
    assert.equal(await page.textContent('.load-error'), '');
  });

  test('Linux: a denied manager Retry expires once the requested frontend is loaded', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.route('**/nim.wasm', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.click('#run');
    await page.locator('.load-error').getByText('nim.wasm: HTTP 503').waitFor();
    await page.click('#manage');
    const row = page.locator('#inventory .entry').first();
    await denyNextCompilerLock(page);
    await row.getByText('Retry', { exact: true }).click();
    await row.getByText('Storage access denied').waitFor();
    await page.click('#dismiss');
    await run(page);
    await page.click('#manage');
    assert.match(await row.innerText(), /Partial/);
    assert.deepEqual(await row.locator('button').allTextContents(), ['Download', 'Remove']);
    const requested = trackPackageDownloads(page);
    await row.getByText('Download', { exact: true }).click();
    await row.getByText(/^Downloaded/).waitFor();
    assert.deepEqual(
      requested.sort(),
      Object.keys(nim.files)
        .filter((f) => nim.files[f].folder || f === 'stdlib.json')
        .sort(),
    );
  });

  test('Linux: an earlier frontend Retry cannot clear a newer WASI failure', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.route('**/nim.wasm', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.click('#run');
    const error = page.locator('.load-error');
    await error.getByText('nim.wasm: HTTP 503').waitFor();
    await page.click('#manage');
    const row = page.locator('#inventory .entry').first();
    let release;
    const block = new Promise((resolve) => {
      release = resolve;
    });
    await page.route('**/nim.wasm', async (route) => {
      await block;
      await route.continue();
    });
    const retry = page.waitForRequest('**/nim.wasm');
    await row.getByText('Retry', { exact: true }).click();
    await retry;
    await page.click('#dismiss');
    try {
      await page.selectOption('.runtime', 'wasi');
      await page.route('**/clang.wasm.gz', (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.click('#run');
      await error.getByText('clang.wasm.gz: HTTP 503').waitFor();
    } finally {
      release();
    }
    await page.click('#manage');
    await row.getByText('Remove', { exact: true }).waitFor();
    assert.equal(await error.textContent(), 'clang.wasm.gz: HTTP 503');
    assert.match(await row.innerText(), /clang\.wasm\.gz: HTTP 503/);
    await row.getByText('Retry', { exact: true }).click();
    await row.getByText(/Library index missing/).waitFor();
    assert.equal(await error.textContent(), '');
  });

  test('Linux: another tab retires a frontend Retry only after verified recovery', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.route('**/nim.wasm', (route) => route.fulfill({ status: 503 }));
    await page.click('#run');
    const error = page.locator('.load-error');
    await error.getByText('nim.wasm: HTTP 503').waitFor();
    // The right URL and length are not proof that the frontend was repaired.
    await page.evaluate(
      async ({ url, size }) => {
        const cache = await caches.open('nimplay-compilers-v1');
        await cache.put(url, new Response(new Uint8Array(size)));
      },
      {
        url: '/compilers/' + nim.id + '/nim.wasm?v=' + nim.files['nim.wasm'].sha256,
        size: nim.files['nim.wasm'].size,
      },
    );
    await page.click('#manage');
    const rows = page.locator('#inventory .entry');
    const row = rows.first();
    await row.getByText('Remove', { exact: true }).waitFor();
    assert.match(await row.innerText(), /nim\.wasm: HTTP 503/);
    assert.match(await row.innerText(), /Retry/);

    const other = await page.context().newPage();
    await other.goto(page.url());
    await other.selectOption('.runtime', 'linux');
    const requested = trackPackageDownloads(page);
    await run(other);
    // Wait for the cross-tab notification, not a local dialog refresh.
    await rows
      .filter({ hasText: 'Linux ARM64' })
      .getByText(/Not verified/)
      .waitFor();
    assert.match(await row.innerText(), /Partial/);
    assert.doesNotMatch(await row.innerText(), /503|Retry/);
    assert.deepEqual(await row.locator('button').allTextContents(), ['Download', 'Remove']);
    assert.equal(await error.textContent(), 'nim.wasm: HTTP 503');
    assert.deepEqual(requested, []);
  });

  test('Linux: one expected-output case starts without compiler scratch files', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await setSource(
      page,
      `import std/os
echo fileExists("/tmp/1.c"), " ", fileExists("/tmp/nimbase.h")`,
    );
    await page.click('#input');
    await page.check('#test-mode');
    await page.locator('#inputs textarea').nth(1).fill('false false');
    await run(page);
    assert.equal(await page.locator('.case-results .pass').count(), 1, await page.textContent('.result'));
  });

  test('Linux: guest loopback and filesystem isolated across panes and stdin cases', async (t) => {
    const older = packages.find((p) => p.linux && p.id === '1.6.0') || nim;
    const page = await open(t, `#v=${nim.id},${older.id}`, { memory: 8 });
    for (const target of await page.locator('.runtime').all()) await target.selectOption('linux');
    await setSource(
      page,
      `import std/[net, os]
echo fileExists("/tmp/1.c"), " ", fileExists("/tmp/nimbase.h")
doAssert not fileExists("/tmp/marker")
writeFile("/tmp/marker", stdin.readLine())
let server = newSocket()
server.bindAddr(Port(19643), "127.0.0.1")
server.listen()
sleep(100)
echo readFile("/tmp/marker")
server.close()`,
    );
    await page.click('#input');
    await page.check('#test-mode');
    await page.click('#add-case');
    for (const [i, text] of ['first', 'second'].entries()) {
      await page
        .locator('#inputs textarea')
        .nth(i * 2)
        .fill(text);
      await page
        .locator('#inputs textarea')
        .nth(i * 2 + 1)
        .fill('false false\n' + text);
    }
    const requests = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));
    await run(page);
    assert.equal(
      await page.locator('.case-results .pass').count(),
      4,
      await page.locator('.result').allTextContents(),
    );
    assert.equal(requests.filter((p) => p.endsWith('/kernel.gz')).length, 1);
    assert.ok(!requests.some((p) => wasiPaths.has(p)));
  });

  async function isolate(page) {
    await page.route('**/*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'cross-origin-opener-policy': 'same-origin',
          'cross-origin-embedder-policy': 'require-corp',
        },
      });
    });
    await page.reload();
  }

  test('Linux: threads on one CPU and opt-in SMP on isolated origins only', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const mode = page.locator('.linux-options select');
    const program = `import std/cpuinfo
var resultValue: int
proc calculate() {.thread.} = resultValue = 42
var thread: Thread[void]
createThread(thread, calculate)
joinThread(thread)
echo countProcessors(), " ", resultValue`;
    for (const cpus of [1, 2]) {
      if (cpus === 2) await isolate(page);
      await page.selectOption('.runtime', 'linux');
      assert.equal(await mode.locator('[value=smp]').isDisabled(), cpus === 1);
      await mode.selectOption(cpus === 1 ? 'threads' : 'smp');
      await setSource(page, program);
      await run(page);
      assert.equal(await page.textContent('.result'), `${cpus} 42\n`);
    }
  });

  async function waitForPixel(page, x, y, color) {
    await page.waitForFunction(
      ([x, y, color]) => {
        const ctx = document.querySelector('.output canvas').getContext('2d');
        const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
        return ((r << 16) | (g << 8) | b) === color;
      },
      [x, y, color],
    );
  }

  async function runDisplay(page, color = 0x3096d2, x = 100, y = 100) {
    // Linux and Xwayland startup may take most of the worker's first 30 s.
    page.setDefaultTimeout(35000);
    await page.click('#run');
    const canvas = page.locator('.output canvas');
    await canvas.waitFor();
    await waitForPixel(page, x, y, color);
    return canvas;
  }

  test('Linux: SDL2 paints the real display and accepts keyboard input', async (t) => {
    const page = await open(t);
    await page.selectOption('#examples', 'linux-sdl');
    const canvas = await runDisplay(page);
    await canvas.press('KeyA');
    await page.locator('.state').filter({ hasText: 'Exit 0' }).waitFor();
    assert.equal(await page.textContent('.result'), 'Window closed\n');
  });

  test('Linux: SDL3, TTF and Image load together and a click reaches the window', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.check('.linux-display');
    await setSource(
      page,
      `
proc TTF_Init(): bool {.cdecl, importc, dynlib: "libSDL3_ttf.so.0".}
proc IMG_Version(): cint {.cdecl, importc, dynlib: "libSDL3_image.so.0".}
{.push cdecl, importc, dynlib: "libSDL3.so.0".}
proc SDL_Init(flags: uint32): bool
proc SDL_CreateWindow(title: cstring; w, h: cint; flags: uint64): pointer
proc SDL_GetWindowSurface(win: pointer): pointer
proc SDL_FillSurfaceRect(surface, rect: pointer; color: uint32): bool
proc SDL_MapSurfaceRGB(surface: pointer; r, g, b: uint8): uint32
proc SDL_UpdateWindowSurface(win: pointer): bool
proc SDL_WaitEventTimeout(event: pointer; ms: cint): bool
{.pop.}
doAssert SDL_Init(0x20) and TTF_Init() and IMG_Version() >= 3000000
let window = SDL_CreateWindow("Demo", 400, 300, 0)
doAssert window != nil
let frame = SDL_GetWindowSurface(window)
doAssert SDL_FillSurfaceRect(frame, nil, SDL_MapSurfaceRGB(frame, 48, 150, 210))
doAssert SDL_UpdateWindowSurface(window)
var event: array[16, uint64]
while SDL_WaitEventTimeout(addr event, 10000):
  if uint32(event[0]) == 0x401: # SDL_EVENT_MOUSE_BUTTON_DOWN
    echo "Hello"
    break`,
    );
    const canvas = await runDisplay(page, 0x3096d2, 400, 225);
    await canvas.click();
    await page.locator('.state').filter({ hasText: 'Exit 0' }).waitFor();
    assert.equal(await page.textContent('.result'), 'Hello\n');
  });

  async function checkStudioExit(page, canvas, expected) {
    const state = page.locator('.state');
    await state.filter({ hasText: /Exit|Failed/ }).waitFor();
    assert.equal(await state.innerText(), 'Exit 0', await page.textContent('.output'));
    assert.equal(await page.textContent('.result'), expected + '\n');
    assert.ok(await canvas.isVisible());
    const corner = await canvas.evaluate((c) => [...c.getContext('2d').getImageData(0, 0, 1, 1).data]);
    assert.deepEqual(corner, [16, 22, 41, 255], 'the header must survive SDL shutdown');
  }

  async function studio(t, name, mode = 'single') {
    const page = await open(t);
    if (mode === 'smp') await isolate(page);
    await page.selectOption('#examples', 'linux-' + name);
    assert.deepEqual(await page.locator('#file-tabs button').allTextContents(), ['main.nim', 'studio.nim']);
    assert.equal(await page.inputValue('.runtime'), 'linux');
    assert.equal(await page.inputValue('.linux-options select'), mode);
    assert.ok(await page.isChecked('.linux-display'));
    assert.ok(!(await page.isChecked('.linux-audio')));
    const expected = await page.textContent('#lesson pre');
    const canvas = await runDisplay(page, 0x101629, 0, 0);
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    // Input is in CSS pixels, but sample the actual 800x450 guest output.
    const point = (x, y) => [box.x + (x * box.width) / 800, box.y + (y * box.height) / 450];
    return {
      canvas,
      mouse: page.mouse,
      point,
      pixel: (x, y, color) => waitForPixel(page, x, y, color),
      click: (x, y, button = 'left') => page.mouse.click(...point(x, y), { button }),
      async finish() {
        await canvas.press('Escape');
        await checkStudioExit(page, canvas, expected);
      },
    };
  }

  test('Linux: Paint still accepts input after 30 seconds and preserves the drawing on Esc', async (t) => {
    const page = await open(t);
    await page.selectOption('#examples', 'linux-paint');
    // Let the compositor sample the exposed desktop for several frames after SDL_Quit.
    await setSource(page, (await source(page)) + '\nimport std/os\nsleep(250)');
    const canvas = await runDisplay(page, 0x101629, 0, 0);
    // The guest SDL clock is independent of Playwright's page clock. Cross
    // both the old 20 s example limit and the 30 s worker deadline in real time.
    await page.waitForTimeout(31000);
    assert.match(await page.innerText('.state'), /Running/, await page.textContent('.output'));
    await canvas.click();
    await waitForPixel(page, 400, 225, 0x5564db);
    const drawing = await canvas.evaluate((c) => c.toDataURL());
    await canvas.press('Escape');
    await checkStudioExit(page, canvas, 'Paint closed');
    assert.ok(
      await canvas.evaluate((c, before) => c.toDataURL() === before, drawing),
      'the final drawing must still include the new brush stroke',
    );
  });

  test('Linux: the display startup deadline includes loading the worker', async (t) => {
    const page = await open(t);
    await page.selectOption('#examples', 'linux-sdl');
    await page.clock.install();
    await page.route(/\/worker(?:-[\w-]+)?\.js(?:\?|$)/, async (route) => {
      await page.clock.fastForward(31000);
      await route.continue();
    });
    await page.click('#run');
    await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
    assert.match(await page.textContent('.output'), /Execution timed out/);
    assert.ok(await page.locator('.output canvas').isHidden());
  });

  test('Linux: the display startup deadline stays active until Xwayland reports Running', async (t) => {
    const page = await open(t);
    await page.selectOption('#examples', 'linux-sdl');
    await page.clock.install();
    // Withhold only the readiness signal. Even a real SDL frame must not
    // disarm the watchdog while the pane is still at Starting display.
    await page.evaluate(() => {
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', (event) => {
            if (event.data.stage === 'Running') event.stopImmediatePropagation();
          });
        }
      };
    });
    const canvas = await runDisplay(page);
    await page.locator('.state').filter({ hasText: 'Starting display' }).waitFor();
    await page.clock.fastForward(31000);
    await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
    assert.match(await page.textContent('.output'), /Execution timed out/);
    assert.ok(await canvas.isHidden());
  });

  test('Linux: Stop releases the only slot after an unlimited display run with stdin', async (t) => {
    const page = await open(t, '', { memory: 2 });
    await page.selectOption('#examples', 'linux-sdl');
    await page.click('#input');
    await page.locator('#inputs textarea').first().fill('plain stdin');
    await page.clock.install();
    const canvas = await runDisplay(page);
    await page.clock.fastForward(60000);
    // SDL2 window used to quit on its own after five seconds of guest time.
    await page.waitForTimeout(6000);
    assert.ok(await canvas.isVisible());
    assert.match(await page.innerText('.state'), /Running/);
    await page.click('#run');
    await canvas.waitFor({ state: 'hidden' });
    await page.uncheck('.linux-display');
    await setSource(page, 'import std/os\nwhile true: sleep(100)');
    await page.click('#run');
    await page.locator('.state').filter({ hasText: 'Running' }).waitFor();
    await page.clock.fastForward(31000);
    await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
    assert.match(await page.textContent('.output'), /Execution timed out/);
  });

  test('Linux: display test cases share one execution deadline across guests and frames', async (t) => {
    const page = await open(t);
    await page.selectOption('#examples', 'linux-paint');
    await page.click('#input');
    await page.check('#test-mode');
    await page.click('#add-case');
    await page.clock.install();
    const canvas = await runDisplay(page, 0x101629, 0, 0);
    await page.clock.fastForward(16000);
    await canvas.click();
    await waitForPixel(page, 400, 225, 0x5564db);
    await canvas.press('Escape');
    // The second case has a fresh rainbow, but shares the first case's deadline.
    await waitForPixel(page, 400, 225, 0x22a0e9);
    await page.clock.fastForward(15000);
    await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
    assert.match(await page.textContent('.output'), /Execution timed out/);
    assert.ok(await canvas.isHidden());
  });

  test('Linux: Paint draws a continuous stroke with the selected brush and erases it', async (t) => {
    const { click, pixel, point, mouse, finish } = await studio(t, 'paint');
    await pixel(799, 449, 0x101629); // the full desktop fits in the output
    await pixel(400, 200, 0x00ac93); // rainbow
    await click(730, 32); // Clear
    await pixel(400, 200, 0xfff9ec);
    await click(354, 32); // coral
    await click(644, 32); // large brush
    await mouse.move(...point(100, 270));
    await mouse.down();
    await mouse.move(...point(300, 270));
    await mouse.up();
    await pixel(200, 284, 0xff796d);
    await click(200, 270, 'right');
    await pixel(200, 284, 0xfff9ec);
    await finish();
  });

  test('Linux: Bouncing Balls pauses, accepts a new ball and resumes motion', async (t) => {
    const { click, pixel, canvas, finish } = await studio(t, 'balls');
    await canvas.press('Space');
    await click(722, 32); // reset to known positions while paused
    await click(200, 200);
    await pixel(200, 200, 0xff796d);
    await canvas.press('Space');
    await pixel(200, 200, 0x202b45);
    await finish();
  });

  test('Linux: Game of Life toggles a cell and steps a blinker', async (t) => {
    const { click, pixel, finish } = await studio(t, 'life');
    await click(722, 32); // reset and pause
    await click(40, 93);
    await pixel(40, 93, 0x58e4c4);
    await pixel(152, 301, 0x202b45);
    await click(608, 32); // step
    await pixel(152, 301, 0x58e4c4);
    await pixel(40, 93, 0x202b45);
    await finish();
  });

  test('Linux: Calculator recovers from division by zero and computes 7 * 6', async (t) => {
    const { click, pixel, canvas, finish } = await studio(t, 'calculator');
    for (const key of ['1', '/', '0', 'Enter']) await canvas.press(key);
    await pixel(46, 230, 0xff796d); // DIVIDE BY 0
    await click(446, 362); // C
    await click(446, 110); // 7
    await click(734, 194); // *
    await click(638, 194); // 6
    await click(638, 362); // =
    await finish(); // checks Display: 42
  });

  test('Linux: Calculator accepts digits, multiplication and Enter from the numeric keypad', async (t) => {
    const { canvas, finish } = await studio(t, 'calculator');
    for (const key of ['Numpad7', 'NumpadMultiply', 'Numpad6', 'NumpadEnter']) await canvas.press(key);
    await finish(); // checks Display: 42
  });

  for (const mode of ['threads', 'smp']) {
    test(`Linux: Mandelbrot zooms and resets both thread stripes (${mode})`, async (t) => {
      const { click, pixel, finish } = await studio(t, 'mandelbrot', mode);
      async function stripes(color) {
        await pixel(650, 236, color);
        await pixel(650, 238, color);
      }
      await stripes(0x4552a9);
      await click(400, 237);
      await stripes(0x101629);
      await click(722, 32);
      await stripes(0x4552a9);
      await finish();
    });
  }

  test('Linux: SDL2 releases overlapping mouse buttons in press order', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    await page.check('.linux-display');
    await setSource(
      page,
      `{.push dynlib: "libSDL2-2.0.so.0", importc, cdecl.}
proc SDL_Init(flags: uint32): cint
proc SDL_CreateWindowAndRenderer(w, h, flags: cint; window, renderer: ptr pointer): cint
proc SDL_SetRenderDrawColor(renderer: pointer; r, g, b, a: uint8): cint
proc SDL_RenderClear(renderer: pointer): cint
proc SDL_RenderPresent(renderer: pointer)
proc SDL_WaitEvent(event: pointer): cint
proc SDL_GetMouseState(x, y: ptr cint): uint32
proc SDL_Quit()
{.pop.}
doAssert SDL_Init(32) == 0
var window, renderer: pointer
doAssert SDL_CreateWindowAndRenderer(800, 450, 0, addr window, addr renderer) == 0
discard SDL_SetRenderDrawColor(renderer, 48, 150, 210, 255)
discard SDL_RenderClear(renderer)
SDL_RenderPresent(renderer)
var event: array[16, uint64]
while SDL_WaitEvent(addr event) != 0:
  case event[0] and 0xffffffff'u64
  of 0x401: echo "down ", event[2] and 0xff # SDL_MouseButtonEvent.button
  of 0x402: echo "up ", event[2] and 0xff
  of 0x300: break # SDL_KEYDOWN after the last release
  else: discard
echo "mask ", SDL_GetMouseState(nil, nil)
SDL_Quit()`,
    );
    const canvas = await runDisplay(page);
    await canvas.hover();
    for (const button of ['left', 'right']) await page.mouse.down({ button });
    for (const button of ['left', 'right']) await page.mouse.up({ button });
    await canvas.press('KeyA');
    await page.locator('.state').filter({ hasText: 'Exit 0' }).waitFor();
    assert.equal(await page.textContent('.result'), 'down 1\ndown 3\nup 1\nup 3\nmask 0\n');
  });

  test('Linux: interrupted drags release held buttons before the next physical mouseup', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const canvas = page.locator('.output canvas');
    await canvas.evaluate(async (el) => {
      const { devices } = await import(window.workspace);
      const io = devices(el.parentElement, { display: true });
      window.changes = [];
      io.connect({
        postMessage({ button, down }) {
          if (button) window.changes.push([button, down]);
        },
      });
      el.addEventListener('pointerdown', (event) => {
        window.pointerId = event.pointerId;
      });
      el.hidden = false;
    });
    await canvas.hover();
    for (const type of ['pointercancel', 'lostpointercapture', 'blur']) {
      await page.mouse.down({ button: 'middle' });
      const changes = await canvas.evaluate((el, type) => {
        if (type === 'blur') window.dispatchEvent(new Event('blur'));
        else el.dispatchEvent(new PointerEvent(type, { pointerId: window.pointerId }));
        return window.changes.splice(0);
      }, type);
      assert.deepEqual(
        changes,
        [
          ['middle', true],
          ['middle', false],
        ],
        type,
      );
      await page.mouse.up({ button: 'middle' });
    }
    assert.deepEqual(await page.evaluate(() => window.changes), []);
  });

  test('Linux: a cancelled program releases its worker and the verified SDK works offline', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    const requests = [];
    page.on('request', (r) => requests.push(new URL(r.url()).pathname));
    await setSource(
      page,
      `import std/os
writeFile("/tmp/marker", "old")
while true: sleep(100)`,
    );
    await page.click('#run');
    await page.locator('.state').filter({ hasText: 'Running' }).waitFor();
    await page.click('#run');
    await page.waitForFunction(() => document.querySelector('#run span').textContent !== 'Stop');
    await page.context().setOffline(true);
    await setSource(
      page,
      `import std/os
doAssert not fileExists("/tmp/marker")
echo "ready"
quit(7)`,
    );
    await run(page, 7);
    assert.equal(await page.textContent('.result'), 'ready\n');
    assert.equal(requests.filter((path) => path.endsWith('/kernel.gz')).length, 1);
    assert.ok(!requests.some((path) => wasiPaths.has(path)));
    await page.click('#manage');
    const core = page.locator('#inventory .entry').filter({ hasText: 'Linux ARM64' });
    await core.getByRole('button', { name: 'Remove' }).click();
    await core.getByRole('button', { name: 'Download' }).waitFor();
    assert.ok(
      await page.evaluate(async () => {
        const keys = await (await caches.open('nimplay-compilers-v1')).keys();
        return keys.some((k) => k.url.includes('/nim.wasm')) && !keys.some((k) => k.url.includes('/linux/'));
      }),
    );
  });

  test('Linux: failed offline repair invalidates only the damaged installation', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const rows = page.locator('#inventory .entry');
    const frontend = rows.filter({ hasText: 'Nim ' + nim.version });
    const core = rows.filter({ hasText: 'Linux ARM64' });
    await page.click('#manage');
    for (const row of [frontend, core]) {
      await row.getByText('Download', { exact: true }).click();
      await row.getByText(/Downloaded/).waitFor();
    }
    await page.click('#dismiss');
    await corruptFile(page, 'kernel.gz');
    // A verified HTTP cache hit can still repair Cache Storage offline.
    await (await page.context().newCDPSession(page)).send('Network.clearBrowserCache');
    await page.context().setOffline(true);
    await page.selectOption('.runtime', 'linux');
    await page.click('#run');
    await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
    assert.match(await page.innerText('.output'), /Reconnect and retry.*kernel\.gz/);
    await page.selectOption('.runtime', 'wasi');
    await page.click('#manage');
    assert.match(await frontend.locator('span').innerText(), /Downloaded/);
    assert.match(await core.locator('span').innerText(), /Not verified/);
    await page.context().setOffline(false);
    const requested = trackPackageDownloads(page);
    await core.getByText('Verify', { exact: true }).click();
    await core.getByText(/Downloaded/).waitFor();
    assert.deepEqual(requested, ['kernel.gz']);
  });

  test('Linux: oversized executables report the test case copy limit before execution', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    const result = await page.evaluate(async (id) => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.id === id);
      const source = '{.emit: "unsigned char container[17*1024*1024] = {1};".}\necho 42';
      return compiler.start(source, 'run', '', {
        linux: { mode: 'single' },
        cases: [{ input: '', expected: '42\n' }],
      });
    }, nim.id);
    assert.equal(result.code, 1);
    assert.equal(result.stderr, 'Linux executable exceeds the 16 MiB test case limit.\n');
    assert.equal(result.output, '');
    assert.equal(result.cases, undefined);
    assert.ok(!result.truncated);
  });

  test('Linux: enforce the combined output limit even in a set of test cases', async (t) => {
    const page = await open(t);
    const results = await page.evaluate(async (id) => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.id === id);
      const linux = { mode: 'single' },
        cases = [
          { input: '', expected: '' },
          { input: '', expected: '' },
        ];
      const results = [];
      for (const n of [150000, 270000]) {
        const result = await compiler.start(`import std/strutils\necho "x".repeat(${n})`, 'run', '', {
          linux,
          cases,
        });
        results.push([result.code, result.output.length, result.stderr]);
      }
      return results;
    }, nim.id);
    for (const result of results) assert.deepEqual(result, [1, 0, 'Output limit reached (256 KiB)\n']);
  });

  test('Linux: ALSA delivers stereo frames to Web Audio without a display', async (t) => {
    const page = await open(t, '#v=' + nim.id);
    // Observe real scheduled buffers. Write only silence; no speaker required.
    await page.evaluate(() => {
      const start = AudioBufferSourceNode.prototype.start;
      window.stereoFrames = 0;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer.numberOfChannels === 2) window.stereoFrames += this.buffer.length;
        return start.apply(this, args);
      };
    });
    await page.selectOption('.runtime', 'linux');
    await page.check('.linux-audio');
    await setSource(
      page,
      `{.push dynlib: "libasound.so.2", cdecl, importc.}
proc snd_pcm_open(p: ptr pointer, name: cstring, stream, mode: cint): cint
proc snd_pcm_set_params(p: pointer, fmt, access: cint, ch, rate: cuint, resample: cint, latency: cuint): cint
proc snd_pcm_writei(p, data: pointer, frames: culong): clong
proc snd_pcm_drain(p: pointer): cint
proc snd_pcm_close(p: pointer): cint
{.pop.}
var samples: array[48000, int16]
var pcm: pointer
doAssert snd_pcm_open(addr pcm, "hw:0,0", 0, 0) == 0
doAssert snd_pcm_set_params(pcm, 2, 3, 2, 48000, 1, 100000) == 0
doAssert snd_pcm_writei(pcm, addr samples[0], 24000) == 24000
doAssert snd_pcm_drain(pcm) == 0
discard snd_pcm_close(pcm)`,
    );
    await run(page);
    assert.ok(await page.evaluate(() => window.stereoFrames > 0));
    assert.ok(await page.locator('.output canvas').isHidden());
  });
};
