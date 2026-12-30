// Opt-in: these smoke tests fetch third-party code and are intentionally not
// part of CI. Keep normal tests deterministic with local registry fixtures.
module.exports = ({ test, assert, open, run, packages }) => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const { rangeValue } = require('../web/src/examples/packages/index.ts');
  const retroui = 'f104469e3e7c943e5739cf8c94909fe719338ee6';
  const nimx = '302ee6cb36f021a4298ff6e08ae7f1e186cc44be';

  async function install(page) {
    page.setDefaultTimeout(480000);
    await page.click('#packages');
    const row = page.locator('#package-list .entry').first();
    await row.getByText('Download', { exact: true }).click();
    await row.getByText('Remove', { exact: true }).or(page.locator('#package-status.failed')).waitFor();
    assert.ok(!(await page.isVisible('#package-status.failed')), await page.textContent('#package-status'));
    await page.click('#close-packages');
    return page.evaluate(async () => (await import(window.workspace)).packageLocks());
  }

  async function gui(t, name, pins, source, mode = 'single', flags = '') {
    const linux = { mode, display: true, audio: false };
    const page = await open(
      t,
      `#b=${Buffer.from(source).toString('base64url')}&v=2.4.4&o=${encode([{ linux }])}` +
        `&p=${name}@${pins[name]}&r=${encode(pins)}&flags=${encodeURIComponent(flags)}`,
    );
    assert.deepEqual(await install(page), pins);
    await page.route(/^https:\/\//, (route) => route.abort()); // Only the local SDK is needed now.
    await page.click('#run');
    const canvas = page.locator('.output canvas');
    const finished = page.locator('.state').filter({ hasText: /Failed|Exit/ });
    await page.locator('.output canvas:visible').or(finished).waitFor({ timeout: 150000 });
    assert.ok(await canvas.isVisible(), await page.innerText('.output'));
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    return {
      pixel: (x, y, color) =>
        page.waitForFunction(
          ([x, y, color]) => {
            const ctx = document.querySelector('.output canvas').getContext('2d');
            const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
            return ((r << 16) | (g << 8) | b) === color;
          },
          [x, y, color],
          { timeout: 20000 },
        ),
      click: (x, y) =>
        page.mouse.click(box.x + (x * box.width) / 800, box.y + (y * box.height) / 450, { delay: 120 }),
    };
  }

  test(
    'Live packages: Nimony runs the pinned nimvcl range lesson',
    { skip: !packages.some((c) => c.id === 'nimony-6.0.0') },
    async (t) => {
      const page = await open(t);
      await page.selectOption('#examples', rangeValue.id);
      assert.deepEqual(await install(page), rangeValue.locks);
      await page.route(/^https:\/\//, (route) => route.abort());
      await run(page);
      assert.equal(await page.textContent('.output'), rangeValue.expected + '\n');
    },
  );

  test('Live packages: nimvcl button opens and dismisses a Hello dialog', async (t) => {
    const { pixel, click } = await gui(
      t,
      'nimvcl',
      rangeValue.locks,
      `import nimvcl

form MainForm:
  caption = "Demo"; width = 400; height = 300
  Button okBtn:
    caption = "&OK"; align = alBottom
    onClick = proc(sender: Control) = showMessage("Hello")

when isMainModule:
  Application.run(newMainForm())`,
    );
    await pixel(201, 76, 0xf3f4f6);
    await pixel(599, 374, 0xf3f4f6);
    await pixel(300, 70, 0);
    await click(400, 360);
    await pixel(300, 70, 0x2563eb); // Modal OK button, outside the 400 x 300 main form.
    await click(300, 62);
    await pixel(300, 70, 0);
  });

  test('Live packages: retroui loads embedded fonts and opens an X11 window', async (t) => {
    const { pixel } = await gui(
      t,
      'retroui',
      { retroui },
      `import retroui

var name = "World"
var greeting = ""

app "Hello", 320, 120:
  row([50, -1]):
    label "&Name:"
    edit name
  row:
    if button("&Greet", isDefault = true):
      greeting = "Hello, " & name & "!"
    if button("E&xit"): quitApp()
  label greeting`,
      'threads',
      '-d:retroNoSimd -d:retroLean -d:release',
    );
    await pixel(220, 52, 0xffffff);
    await pixel(320, 52, 0);
  });

  test('Live packages: nimx installs through its exact jsDelivr revision after GitHub HTTP 403', async (t) => {
    const page = await open(t, '#b=&p=nimx@' + nimx);
    await page.route('https://api.github.com/repos/yglukhov/nimx/**', (route) =>
      route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' } }),
    );
    const approved = new Set([
      'yglukhov/ttf',
      'yglukhov/async_http_request',
      'yglukhov/android',
      'tormund/nester',
      'yglukhov/clipboard',
      'kedean/nest',
    ]);
    page.on('dialog', (d) =>
      d
        .message()
        .split('\n')
        .slice(2)
        .every((name) => approved.has(name))
        ? d.accept()
        : d.dismiss(),
    );
    const pins = await install(page);
    assert.equal(pins.nimx, nimx);
    assert.ok(pins.sdl2 && pins.opengl && pins.ttf && pins.clipboard);
  });
};
