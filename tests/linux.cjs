module.exports = ({ test, assert, open, run, setSource, packages, nimony, corruptFile, trackPackageDownloads }) => {
  const nim = packages.find(p => p.linux && p.id === '2.4.4');
  if (!nim) return;

  test('Linux: mixed targets share the frontend and survive sharing and format changes', async t => {
    const page = await open(t);
    await page.context().grantPermissions(['clipboard-write', 'clipboard-read']);
    const requests = [];
    page.on('request', r => requests.push(new URL(r.url()).pathname));
    await page.selectOption('#examples', 'linux-layout');
    const targets = page.locator('.runtime');
    assert.deepEqual(await targets.evaluateAll(all => all.map(el => el.value)), ['wasi', 'linux']);
    assert.deepEqual(requests.filter(path => path.includes('/compilers/')), []);
    await run(page);
    assert.deepEqual(await page.locator('.result').allTextContents(), ['wasm32: 32-bit int\n', 'arm64: 64-bit int\n']);
    assert.equal(await page.locator('.download-wasm').count(), 1);
    for (const [name, meta] of Object.entries(nim.files)) {
      assert.equal(requests.filter(p => p === `/compilers/${meta.folder || nim.id}/${name}`).length, 1, name);
    }
    for (const [name, meta] of Object.entries(nim.linux)) {
      assert.equal(requests.includes('/compilers/linux/' + name), meta.layer === 'core', name);
    }
    await page.click('#share');
    await page.getByText('Link copied', { exact: true }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    await page.goto('about:blank');
    await page.goto(link);
    await targets.last().waitFor();
    assert.deepEqual(await targets.evaluateAll(all => all.map(el => el.value)), ['wasi', 'linux']);
    const formats = page.locator('.format');
    await formats.last().selectOption('wasm');
    assert.ok(await targets.last().isHidden());
    await formats.last().selectOption('run');
    assert.equal(await targets.last().inputValue(), 'linux');
  });

  test('Linux: Compare in C view does not copy Linux options into Nimony', { skip: !nimony }, async t => {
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

  test('Linux: guest loopback and filesystem isolated across panes and stdin cases', async t => {
    const older = packages.find(p => p.linux && p.id === '1.6.0') || nim;
    const page = await open(t, `#v=${nim.id},${older.id}`, { memory: 8 });
    for (const target of await page.locator('.runtime').all()) await target.selectOption('linux');
    await setSource(page, `import std/[net, os]
echo fileExists("/tmp/1.c"), " ", fileExists("/tmp/nimbase.h")
doAssert not fileExists("/tmp/marker")
writeFile("/tmp/marker", stdin.readLine())
let server = newSocket()
server.bindAddr(Port(19643), "127.0.0.1")
server.listen()
sleep(100)
echo readFile("/tmp/marker")
server.close()`);
    await page.click('#input');
    await page.check('#test-mode');
    await page.click('#add-case');
    for (const [i, text] of ['first', 'second'].entries()) {
      await page.locator('#inputs textarea').nth(i * 2).fill(text);
      await page.locator('#inputs textarea').nth(i * 2 + 1).fill('false false\n' + text);
    }
    const requests = [];
    page.on('request', r => requests.push(new URL(r.url()).pathname));
    await run(page);
    assert.equal(await page.locator('.case-results .pass').count(), 4, await page.locator('.result').allTextContents());
    assert.equal(requests.filter(p => p.endsWith('/linux/kernel.gz')).length, 1);
    assert.ok(!requests.some(p => p.includes('/wasi/')));
  });

  test('Linux: threads on one CPU and opt-in SMP on isolated origins only', async t => {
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
      if (cpus === 2) {
        await page.route('**/*', async route => {
          const response = await route.fetch();
          await route.fulfill({ response, headers: { ...response.headers(),
            'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } });
        });
        await page.reload();
      }
      await page.selectOption('.runtime', 'linux');
      assert.equal(await mode.locator('[value=smp]').isDisabled(), cpus === 1);
      await mode.selectOption(cpus === 1 ? 'threads' : 'smp');
      await setSource(page, program);
      await run(page);
      assert.equal(await page.textContent('.result'), `${cpus} 42\n`);
    }
  });

  test('Linux: SDL2 paints the real display and accepts keyboard input', async t => {
    const page = await open(t);
    await page.selectOption('#examples', 'linux-sdl');
    await page.click('#run');
    const canvas = page.locator('.output canvas');
    await canvas.waitFor();
    await page.waitForFunction(() => {
      const ctx = document.querySelector('.output canvas').getContext('2d');
      const [r, g, b] = ctx.getImageData(100, 100, 1, 1).data;
      return r === 48 && g === 150 && b === 210;
    });
    await canvas.press('KeyA');
    await page.locator('.state').filter({ hasText: 'Exit 0' }).waitFor();
    assert.equal(await page.textContent('.result'), 'Window closed\n');
  });

  test('Linux: a cancelled program releases its worker and the verified SDK works offline', async t => {
    const page = await open(t, '#v=' + nim.id);
    await page.selectOption('.runtime', 'linux');
    const requests = [];
    page.on('request', r => requests.push(new URL(r.url()).pathname));
    await setSource(page, `import std/os
writeFile("/tmp/marker", "old")
while true: sleep(100)`);
    await page.click('#run');
    await page.locator('.state').filter({ hasText: 'Running' }).waitFor();
    await page.click('#run');
    await page.waitForFunction(() => document.querySelector('#run span').textContent !== 'Stop');
    await page.context().setOffline(true);
    await setSource(page, `import std/os
doAssert not fileExists("/tmp/marker")
echo "ready"
quit(7)`);
    await run(page, 7);
    assert.equal(await page.textContent('.result'), 'ready\n');
    assert.equal(requests.filter(path => path.endsWith('/linux/kernel.gz')).length, 1);
    assert.ok(!requests.some(path => path.includes('/wasi/')));
    await page.click('#manage');
    const core = page.locator('#inventory .entry').filter({ hasText: 'Linux ARM64' });
    await core.getByRole('button', { name: 'Remove' }).click();
    await core.getByRole('button', { name: 'Download' }).waitFor();
    assert.ok(await page.evaluate(async () => {
      const keys = await (await caches.open('nimplay-compilers-v1')).keys();
      return keys.some(k => k.url.includes('/nim.wasm')) && !keys.some(k => k.url.includes('/linux/'));
    }));
  });

  test('Linux: failed offline repair invalidates only the damaged installation', async t => {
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
    await page.context().setOffline(true);
    await page.selectOption('.runtime', 'linux');
    await page.click('#run');
    await page.locator('.state').filter({ hasText: 'Failed' }).waitFor();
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

  test('Linux: enforce the combined output limit even in a set of test cases', async t => {
    const page = await open(t);
    const results = await page.evaluate(async id => {
      const { catalog } = await import('./assets/compilers.js');
      const compiler = (await catalog(() => {})).find(p => p.id === id);
      const linux = { mode: 'single' }, cases = [{ input: '', expected: '' }, { input: '', expected: '' }];
      const results = [];
      for (const n of [150000, 270000]) {
        const result = await compiler.start(`import std/strutils\necho "x".repeat(${n})`, 'run', '', { linux, cases });
        results.push([result.code, result.output.length, result.stderr]);
      }
      return results;
    }, nim.id);
    for (const result of results) assert.deepEqual(result, [1, 0, 'Output limit reached (256 KiB)\n']);
  });

  test('Linux: ALSA delivers stereo frames to Web Audio without a display', async t => {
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
    await setSource(page, `{.push dynlib: "libasound.so.2", cdecl, importc.}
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
discard snd_pcm_close(pcm)`);
    await run(page);
    assert.ok(await page.evaluate(() => window.stereoFrames > 0));
    assert.ok(await page.locator('.output canvas').isHidden());
  });
};
