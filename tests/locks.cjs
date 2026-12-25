module.exports = ({ test, assert, open, run, setSource, source, nim }) => {
  const pins = { greeting: 'a'.repeat(40), common: 'b'.repeat(40) };
  const previous = 'c'.repeat(40);
  const registry = 'https://raw.githubusercontent.com/nim-lang/packages/master/packages.json';
  const tree = (name, sha) => `https://api.github.com/repos/example/${name}/git/trees/${sha}?recursive=1`;
  const headers = { 'access-control-allow-origin': '*' };
  const row = (page, name) =>
    page.locator('#package-list .entry').filter({ has: page.getByText(name, { exact: true }) });
  const select = (page, locks = pins) =>
    page.evaluate(
      async (locks) => (await import(window.workspace)).selectPackages(['greeting'], locks),
      locks,
    );
  const state = (page) =>
    page.evaluate(async () => {
      const { packageLocks, packageNames, packageSnapshot } = await import(window.workspace);
      return {
        locks: packageLocks(),
        names: packageNames(),
        mounted: packageSnapshot().map((pkg) => pkg.name),
      };
    });

  async function sharedPins(page) {
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (url) => {
        window.shared = url;
      };
    });
    await page.click('#share');
    const link = new URL(await (await page.waitForFunction(() => window.shared)).jsonValue());
    return JSON.parse(Buffer.from(new URLSearchParams(link.hash.slice(1)).get('r'), 'base64url'));
  }

  async function repositories(page) {
    const requests = [];
    const repos = { ...pins, extra: previous };
    const entries = Object.keys(repos).map((name) => ({
      name,
      method: 'git',
      url: `https://github.com/example/${name}`,
    }));
    entries.push({ name: 'OldCommon', alias: 'NewCommon' }, { name: 'NewCommon', alias: 'common' });
    const files = new Map([[registry, JSON.stringify(entries)]]);
    for (const [name, revision] of Object.entries(repos)) {
      for (const ref of ['HEAD', previous, revision, 'v2']) {
        const sha = ref === 'HEAD' || ref === previous ? previous : revision;
        const sources =
          name === 'greeting'
            ? {
                'greeting.nimble': 'requires "common"',
                'greeting.nim': 'import pkg/common\nexport common',
              }
            : { [name + '.nim']: `const word* = "${sha}"` };
        const entries = Object.entries(sources).map(([path, body]) => {
          files.set(`https://raw.githubusercontent.com/example/${name}/${sha}/${path}`, body);
          return { path, size: body.length, type: 'blob' };
        });
        files.set(tree(name, ref), JSON.stringify({ sha, tree: entries }));
      }
    }
    await page.route(/^https:\/\//, (route) => {
      const url = route.request().url();
      requests.push(url);
      return route.fulfill({ status: files.has(url) ? 200 : 404, headers, body: files.get(url) || '' });
    });
    return requests;
  }

  test('Packages: keyboard opening focuses Search and Escape returns to Packages', async (t) => {
    const page = await open(t);
    await repositories(page);
    const trigger = page.getByRole('button', { name: 'Packages', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Packages' });
    const search = dialog.getByRole('searchbox', { name: 'Search nim-lang/packages' });
    await trigger.press('Enter');
    await search.waitFor();
    assert.ok(await search.evaluate((el) => el === document.activeElement));
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate((el) => el === document.activeElement));
  });

  for (const stage of ['request', 'body']) {
    test(`Packages: a registry ${stage} timeout is visible and retryable`, async (t) => {
      const page = await open(t, '#b=');
      await repositories(page);
      await page.evaluate(() => {
        const timeout = AbortSignal.timeout;
        const timer = new AbortController();
        AbortSignal.timeout = () => timer.signal;
        window.expireRegistry = () => {
          AbortSignal.timeout = timeout;
          timer.abort(new DOMException('The operation timed out.', 'TimeoutError'));
        };
      });
      if (stage === 'body') {
        await page.evaluate((url) => {
          const json = Response.prototype.json;
          Response.prototype.json = function () {
            if (this.url !== url) return json.call(this);
            Response.prototype.json = json;
            window.expireRegistry();
            // Chromium reports AbortError when a timeout interrupts response.json().
            return Promise.reject(new DOMException('The user aborted a request.', 'AbortError'));
          };
        }, registry);
      } else {
        await page.route(
          registry,
          async (route) => {
            await page.evaluate(() => window.expireRegistry());
            await route.abort();
          },
          { times: 1 },
        );
      }
      await page.click('#packages');
      const retry = page.getByText('Retry', { exact: true });
      await retry.waitFor();
      assert.match(await page.textContent('#package-status'), /timed out|timeout/i);
      await retry.click();
      await row(page, 'greeting').getByText('Download').waitFor();
      assert.ok(await page.isHidden('#packages span'));
    });
  }

  for (const reload of [false, true]) {
    test(`Locks: installing another root preserves this project's transitive pin ${reload ? 'after reload' : 'in a stale tab'}`, async (t) => {
      const page = await open(t, '#b=');
      await repositories(page);
      await page.click('#packages');
      await row(page, 'greeting').getByText('Download').click();
      await row(page, 'greeting').getByText('Remove').waitFor();
      await page.click('#close-packages');
      await page.waitForFunction(() => localStorage.getItem(history.state.nimplayDraft));

      const other = await page.context().newPage();
      await repositories(other);
      await other.goto(page.url().split('#')[0] + '#b=&p=common@v2');
      await other.click('#packages');
      await row(other, 'common@v2').getByText('Replace').click();
      await row(other, 'common@v2').getByText('Remove').waitFor();
      assert.deepEqual((await state(other)).locks, { common: pins.common });

      if (reload) await page.reload();
      await page.click('#packages');
      await row(page, 'extra').getByText('Download').click();
      await row(page, 'extra').getByText('Remove').waitFor();
      const locks = { greeting: previous, common: previous, extra: previous };
      const expected = { locks, names: ['greeting', 'extra'], mounted: ['greeting', 'extra'] };
      assert.deepEqual(await state(page), expected);
      await page.click('#close-packages');
      assert.deepEqual(await sharedPins(page), locks);
      await page.reload();
      await page.waitForSelector('#run:enabled');
      assert.deepEqual(await state(page), expected);
      await page.click('#packages');
      await row(page, 'common@v2').getByText('Replace').click();
      await row(page, 'common').getByText('Required', { exact: true }).waitFor();
      assert.deepEqual((await state(page)).mounted, ['greeting', 'extra', 'common']);
      await row(page, 'greeting').getByText('Remove').click();
      await row(page, 'greeting').getByText('Download').waitFor();
      assert.deepEqual((await state(page)).locks, { extra: previous });
    });
  }

  for (const conflict of [false, true]) {
    test(`Locks: a ${conflict ? 'failed' : 'successful'} commit pins newly mounted roots from another tab`, async (t) => {
      const page = await open(t, '#b=&p=common' + (conflict ? ',extra@v2' : ''));
      await repositories(page);
      const other = await page.context().newPage();
      await repositories(other);
      const base = page.url().split('#')[0];
      await other.goto(base + '#b=');
      await other.click('#packages');
      for (const name of conflict ? ['common', 'extra'] : ['common']) {
        await row(other, name).getByText('Download').click();
        await row(other, name).getByText('Remove').waitFor();
      }

      await page.click('#packages');
      const extra = row(page, conflict ? 'extra@v2' : 'extra');
      await extra.getByText('Download').click();
      await extra.getByText(conflict ? 'Replace' : 'Remove').waitFor();
      const locks = conflict ? { common: previous } : { common: previous, extra: previous };
      assert.deepEqual((await state(page)).locks, locks);
      await page.click('#close-packages');
      assert.deepEqual(await sharedPins(page), locks);
      await page.waitForFunction(() => localStorage.getItem(history.state.nimplayDraft));
      other.once('dialog', (dialog) => dialog.accept());
      await other.goto(base + '#b=&p=common@v2');
      await other.click('#packages');
      await row(other, 'common@v2').getByText('Replace').click();
      await row(other, 'common@v2').getByText('Remove').waitFor();
      await page.reload();
      await page.waitForSelector('#run:enabled');
      assert.deepEqual((await state(page)).locks, locks);
      assert.deepEqual((await state(page)).mounted, conflict ? [] : ['extra']);
    });
  }

  async function writeCache(page, packages) {
    await page.evaluate(
      (entries) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open('nimplay-packages');
          request.onerror = reject;
          request.onsuccess = () => {
            const tx = request.result.transaction('sources', 'readwrite');
            tx.objectStore('sources').put(new Map(entries.map((pkg) => [pkg.name, pkg])), 'installed');
            tx.oncomplete = () => {
              request.result.close();
              resolve();
            };
            tx.onabort = reject;
          };
        }),
      packages.map((pkg) => ({
        sha: previous,
        repo: 'example/' + pkg.name,
        dependencies: [],
        files: [],
        size: 0,
        ...pkg,
      })),
    );
  }

  for (const kind of ['legacy', 'invalid', 'missing']) {
    test(`Locks: preserve unrelated roots and pins beside ${kind} cached dependencies`, async (t) => {
      const first = await open(t, '#b=');
      await repositories(first);
      await first.click('#packages');
      const legacy = kind === 'legacy';
      const leaf = legacy ? 'x'.repeat(129) : 'leaf';
      await writeCache(first, [
        { name: 'greeting', sha: pins.greeting, direct: true, dependencies: ['common'] },
        { name: 'common', sha: pins.common, dependencies: [leaf] },
        ...(kind === 'missing'
          ? []
          : [{ name: leaf, files: legacy ? [] : [{ path: 'lib.nim', data: 'not a Blob' }] }]),
        { name: 'extra', direct: true },
      ]);
      const other = await first.context().newPage();
      const requests = await repositories(other);
      const locks = { greeting: pins.greeting, common: pins.common, extra: previous };
      await other.goto(
        first.url() + '&p=greeting,extra&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'),
      );
      await other.waitForSelector('#run:enabled');
      assert.deepEqual(await state(other), { names: ['greeting', 'extra'], locks, mounted: ['extra'] });
      assert.deepEqual(requests, []);
      await other.click('#packages');
      const message = legacy ? /older release/ : /Invalid or incomplete/;
      assert.match(await other.textContent('#package-manager'), message);
      await row(first, 'greeting').getByText('Download').click();
      await first.locator('#package-status.failed').filter({ hasText: message }).waitFor();
      await other.reload();
      await other.waitForSelector('#run:enabled');
      assert.deepEqual(await state(other), { names: ['greeting', 'extra'], locks, mounted: ['extra'] });
      await other.click('#packages');
      assert.match(await other.textContent('#package-manager'), message);
    });
  }

  test('Locks: legacy records count against limits before downloading source files', async (t) => {
    const page = await open(t, '#b=');
    const requests = await repositories(page);
    await writeCache(page, [
      { name: 'x'.repeat(129), direct: true },
      ...Array.from({ length: 127 }, (_, i) => ({ name: 'kit' + i, direct: true })),
    ]);
    await page.reload();
    await page.click('#packages');
    await page.fill('#package-search', 'extra');
    await row(page, 'extra').getByText('Download').click();
    await page.locator('#package-status.failed').filter({ hasText: 'Package limit' }).waitFor();
    assert.deepEqual(requests, [registry, tree('extra', 'HEAD')]);
  });

  test('Locks: an unrelated removal keeps dependencies of older cached packages', async (t) => {
    const page = await open(t, '#b=&p=extra');
    await repositories(page);
    await writeCache(page, [
      { name: 'x'.repeat(129), direct: true, dependencies: ['common'] },
      { name: 'common', dependencies: ['leaf'] },
      { name: 'leaf' },
      { name: 'extra', direct: true },
    ]);
    await page.reload();
    await page.click('#packages');
    await row(page, 'extra').getByText('Remove').click();
    await row(page, 'extra').getByText('Download').waitFor();
    await page.reload();
    await page.click('#packages');
    await row(page, 'extra').getByText('Download').waitFor();
    for (const name of ['common', 'leaf']) assert.ok(await row(page, name).getByText('Use').isVisible());
    assert.match(await page.textContent('#package-manager'), /older release/);
  });

  test('Locks: removing a package releases blobs loaded at startup', async (t) => {
    const page = await open(t, '#b=&p=common');
    await repositories(page);
    await page.click('#packages');
    const common = row(page, 'common');
    await common.getByText('Download').click();
    await common.getByText('Remove').waitFor();
    await page.reload();
    await page.waitForSelector('#run:enabled');
    await page.evaluate(async () => {
      const { packageSnapshot } = await import(window.workspace);
      window.packageBlob = new WeakRef(packageSnapshot()[0].files[0].data);
    });
    await page.click('#packages');
    await common.getByText('Remove').click();
    await common.getByText('Download').waitFor();
    await page.requestGC();
    assert.ok(await page.evaluate(() => !window.packageBlob.deref()));
  });

  test('Locks: Omit keeps a dependency pinned while another root still needs it', async (t) => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').click();
    await row(page, 'greeting').getByText('Remove').waitFor();
    const locks = { greeting: previous, OldCommon: pins.common };
    await page.evaluate(
      async (locks) => (await import(window.workspace)).selectPackages(['greeting', 'OldCommon'], locks),
      locks,
    );
    await page.click('#packages');
    await row(page, 'OldCommon').getByText('Omit').click();
    assert.deepEqual(await state(page), {
      locks: { greeting: previous, common: pins.common },
      names: ['greeting'],
      mounted: ['greeting'],
    });
    assert.ok(await row(page, 'common').getByText('Replace').isVisible());
  });

  test('Locks: an unrelated alias conflict cannot release a transitive pin during Omit', async (t) => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').click();
    await row(page, 'greeting').getByText('Remove').waitFor();
    const locks = { greeting: previous, common: pins.common };
    await page.evaluate(
      async (locks) =>
        (await import(window.workspace)).selectPackages(
          ['greeting', 'common', 'extra@v1', 'EXTRA@v2'],
          locks,
        ),
      locks,
    );
    await page.click('#packages');
    await row(page, 'common').getByText('Omit').click();
    await row(page, 'EXTRA@v2').getByText('Omit').click();
    assert.deepEqual(await state(page), { locks, names: ['greeting', 'extra@v1'], mounted: ['greeting'] });
    assert.ok(await row(page, 'common').getByText('Replace').isVisible());
  });

  test('Locks: navigation asks before discarding a package selection change', async (t) => {
    const page = await open(t, '#b=&p=greeting');
    await repositories(page);
    await page.click('#packages');
    await row(page, 'greeting').getByText('Omit').click();
    await page.click('#close-packages');
    let prompt;
    page.once('dialog', (dialog) => {
      prompt = dialog.message();
      return dialog.accept();
    });
    await page.goto(page.url().split('#')[0] + '#b=ZWNobyAx&p=extra');
    await page.waitForFunction(
      () => document.querySelector('.CodeMirror').CodeMirror.getValue() === 'echo 1',
    );
    assert.match(prompt, /Discard unsaved changes/);
    assert.deepEqual((await state(page)).names, ['extra']);
  });

  test('Locks: navigation cancels a download before its pins can enter a new project', async (t) => {
    const page = await open(t, '#b=');
    await repositories(page);
    await page.click('#packages');
    const file = `https://raw.githubusercontent.com/example/common/${previous}/common.nim`;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(file, async (route) => {
      await gate;
      await route.abort();
    });
    try {
      const fetching = page.waitForRequest(file);
      await row(page, 'greeting').getByText('Download').click();
      await fetching;
      await page.goto(page.url() + '&p=extra');
      await page.locator('#packages span').filter({ hasText: '1 missing' }).waitFor();
    } finally {
      release();
    }
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').waitFor();
    assert.deepEqual(await state(page), { locks: {}, names: ['extra'], mounted: [] });
  });

  for (const action of ['Download', 'Remove']) {
    test(`Locks: changing projects cancels a pending ${action} transaction`, async (t) => {
      const page = await open(t, '#b=&p=common');
      await repositories(page);
      await page.click('#packages');
      const common = row(page, 'common');
      if (action === 'Remove') {
        await common.getByText('Download').click();
        await common.getByText('Remove').waitFor();
      }
      await page.evaluate(async () => {
        const { selectPackages } = await import(window.workspace);
        const transaction = IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction = function (...args) {
          const tx = transaction.apply(this, args);
          if (this.name === 'nimplay-packages' && tx.mode === 'readwrite') {
            IDBDatabase.prototype.transaction = transaction;
            window.committed = new Promise((resolve) => {
              tx.addEventListener('complete', () => resolve(true));
              tx.addEventListener('abort', () => resolve(false));
            });
            // Change the project while the initial IndexedDB read is still pending.
            queueMicrotask(() => selectPackages(['extra']));
          }
          return tx;
        };
      });
      await common.getByText(action).click();
      await page.waitForSelector('#package-manager', { state: 'hidden' });
      assert.equal(await page.evaluate(() => window.committed), false);
      assert.deepEqual(await state(page), { locks: {}, names: ['extra'], mounted: [] });
    });
  }

  test('Locks: explicit registry lookup resolves aliases before downloading a dependency', async (t) => {
    const page = await open(t, '#b=&p=greeting,Old_Common@v2');
    const requests = await repositories(page);
    assert.deepEqual((await state(page)).names, ['greeting', 'Old_Common@v2']);
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').click();
    await row(page, 'greeting').getByText('Remove').waitFor();
    assert.deepEqual(
      requests.filter((url) => url.includes('/git/trees/')),
      [tree('greeting', 'HEAD'), tree('common', 'v2')],
    );
    assert.ok(await row(page, 'Old_Common@v2').getByText('Remove').isVisible());
    const expected = {
      locks: { greeting: previous, common: pins.common },
      names: ['greeting', 'common@v2'],
      mounted: ['greeting', 'common'],
    };
    assert.deepEqual(await state(page), expected);
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.deepEqual(await state(page), expected);
  });

  test('Locks: partial selections still pin the exact cached packages they mount', async (t) => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').click();
    await row(page, 'greeting').getByText('Remove').waitFor();
    const other = await page.context().newPage();
    await other.goto(page.url() + '#b=&p=greeting,missing');
    await other.waitForSelector('#run:enabled');
    assert.deepEqual(await state(other), {
      locks: { greeting: previous, common: previous },
      names: ['greeting', 'missing'],
      mounted: ['greeting', 'common'],
    });
  });

  for (const locked of [false, true]) {
    test(`Locks: a cached dependency cannot satisfy an unresolved alias ${locked ? 'pin' : 'version'}`, async (t) => {
      const first = await open(t);
      await repositories(first);
      await first.click('#packages');
      await row(first, 'greeting').getByText('Download').click();
      await row(first, 'greeting').getByText('Remove').waitFor();
      const locks = locked ? { greeting: previous, OldCommon: pins.common } : {};
      const page = await first.context().newPage();
      const requests = await repositories(page);
      const pinsParam = Buffer.from(JSON.stringify(locks)).toString('base64url');
      await page.goto(first.url() + '#b=&p=greeting,OldCommon@v2&r=' + pinsParam);
      await page.waitForSelector('#run:enabled');
      assert.deepEqual((await state(page)).mounted, ['greeting']);
      assert.deepEqual(requests, []);
      await page.click('#packages');
      await row(page, 'OldCommon@v2').getByText('Replace').waitFor();
      assert.deepEqual((await state(page)).mounted, ['greeting']);
      await row(page, 'OldCommon@v2').getByText('Replace').click();
      await row(page, 'OldCommon@v2').getByText('Remove').waitFor();
      assert.equal((await state(page)).locks.common, pins.common);
    });
  }

  test('Locks: an unresolved alias pin can refer to the cached root itself', async (t) => {
    const first = await open(t);
    await repositories(first);
    await first.click('#packages');
    await row(first, 'common').getByText('Download').click();
    await row(first, 'common').getByText('Remove').waitFor();
    const page = await first.context().newPage();
    const requests = await repositories(page);
    const locks = { OldCommon: pins.common };
    await page.goto(
      first.url() + '#b=&p=common&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'),
    );
    await page.waitForSelector('#run:enabled');
    assert.deepEqual(await state(page), { names: ['common'], locks, mounted: [] });
    assert.equal(await page.textContent('#packages span'), 'Unresolved');
    assert.deepEqual(requests, []);
    await page.click('#packages');
    await row(page, 'common').getByText('Replace').click();
    await row(page, 'common').getByText('Remove').waitFor();
    assert.deepEqual((await state(page)).locks, { common: pins.common });
  });

  test('Locks: newly mounted cached roots must update an existing draft after registry lookup', async (t) => {
    const first = await open(t);
    await repositories(first);
    await first.click('#packages');
    await row(first, 'extra').getByText('Download').click();
    await row(first, 'extra').getByText('Remove').waitFor();
    const page = await first.context().newPage();
    await repositories(page);
    await page.goto(
      first.url() + '#b=&p=greeting,extra&r=' + Buffer.from(JSON.stringify(pins)).toString('base64url'),
    );
    await page.waitForSelector('#run:enabled');
    await setSource(page, 'echo 42');
    const flush = async () => {
      await page.click('#projects');
      await page.click('#close-projects');
    };
    const draft = async () =>
      page.evaluate(() => JSON.parse(localStorage.getItem(history.state.nimplayDraft)).locks);
    await flush();
    assert.deepEqual(await draft(), pins);
    await page.click('#packages');
    await page.locator('#package-status').filter({ hasText: 'installed' }).waitFor();
    await page.click('#close-packages');
    await flush();
    const current = await state(page);

    assert.deepEqual(current.locks, { ...pins, extra: previous });
    assert.deepEqual(await draft(), current.locks);
  });

  test('Locks: conflicting aliases block installation until an explicit Omit', async (t) => {
    const page = await open(t, '#b=&p=greeting,OldCommon@v2,common@v1');
    const requests = await repositories(page);
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').waitFor();
    assert.match(await page.textContent('#package-status'), /Conflicting.*common/i);
    assert.ok(await row(page, 'greeting').getByText('Download').isDisabled());
    assert.deepEqual(requests, [registry]);
    await row(page, 'common@v1').getByText('Omit').click();
    await row(page, 'greeting').getByText('Download').click();
    await row(page, 'greeting').getByText('Remove').waitFor();
    assert.equal((await state(page)).locks.common, pins.common);
  });

  test('Locks: plan the entire dependency graph before downloading any source files', async (t) => {
    const page = await open(t);
    const requests = await repositories(page);
    await page.route(tree('common', 'HEAD'), (route) =>
      route.fulfill({
        headers,
        json: {
          sha: previous,
          tree: [{ path: 'common.nim', type: 'blob', size: 64 * 1024 * 1024 }],
        },
      }),
    );
    await page.click('#packages');
    await row(page, 'greeting').getByText('Download').click();
    await page.locator('#package-status.failed').filter({ hasText: 'Package size limit' }).waitFor();
    assert.deepEqual(
      requests.filter((url) => url.endsWith('.nim')),
      [],
    );
    assert.deepEqual((await state(page)).locks, {});
  });

  test('Locks: account for cached files and reclaim orphan dependencies during Replace', async (t) => {
    const page = await open(t, '#b=&p=greeting@v2');
    const requests = await repositories(page);
    await writeCache(page, [
      { name: 'greeting', direct: true, dependencies: ['common'] },
      { name: 'common', size: 64 * 1024 * 1024 },
    ]);
    await page.reload();
    await page.click('#packages');
    await row(page, 'extra').getByText('Download').click();
    await page.locator('#package-status.failed').filter({ hasText: 'Package size limit' }).waitFor();
    assert.deepEqual(
      requests.filter((url) => url.endsWith('.nim')),
      [],
    );
    await page.route(tree('greeting', 'v2'), (route) =>
      route.fulfill({
        headers,
        json: {
          sha: pins.greeting,
          tree: [{ path: 'greeting.nim', type: 'blob', size: 'import pkg/common\nexport common'.length }],
        },
      }),
    );
    await row(page, 'greeting@v2').getByText('Replace').click();
    await row(page, 'greeting@v2').getByText('Remove').waitFor();
    assert.deepEqual(await state(page), {
      locks: { greeting: pins.greeting },
      names: ['greeting@v2'],
      mounted: ['greeting'],
    });
    assert.ok(await row(page, 'common').getByText('Download').isVisible());
  });

  test(
    'Locks: restore direct and transitive trees offline and download both only on demand',
    { skip: !nim },
    async (t) => {
      const page = await open(t, '#v=' + nim.id);
      const requests = await repositories(page);
      assert.equal(await select(page), 1);
      assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
      await setSource(page, 'import greeting\necho word');
      await run(page, 1);
      assert.deepEqual(requests, []);
      await page.click('#packages');
      const greeting = row(page, 'greeting');
      await greeting.getByText('Download').waitFor();
      assert.deepEqual(requests, [registry]);
      await greeting.getByText('Download').click();
      await greeting.getByText('Remove').waitFor();
      assert.deepEqual(
        requests.filter((url) => url.includes('/git/trees/')),
        [tree('greeting', pins.greeting), tree('common', pins.common)],
      );
      assert.deepEqual(await state(page), {
        locks: pins,
        names: ['greeting'],
        mounted: ['greeting', 'common'],
      });
      await page.click('#close-packages');
      await run(page);
      assert.equal(await page.textContent('.output'), pins.common + '\n');
    },
  );

  test('Locks: Directory tags and commits travel with their resolved trees to a fresh device', async (t) => {
    const page = await open(t);
    const requests = await repositories(page);
    const refs = { greeting: 'v1.2.3', common: 'd'.repeat(40) };
    const names = Object.entries(refs).map(([name, ref]) => name + '@' + ref);
    // The dependency commit and tag resolve to tree IDs distinct from both refs.
    for (const [name, ref] of Object.entries(refs)) {
      await page.route(tree(name, ref), (route) => route.fallback({ url: tree(name, pins[name]) }));
    }
    await page.goto(page.url() + '#b=&p=' + names.join(','));
    await page.getByText('2 missing', { exact: true }).waitFor();
    async function share() {
      await page.evaluate(() => {
        window.shared = null;
        navigator.clipboard.writeText = async (url) => {
          window.shared = url;
        };
      });
      await page.click('#share');
      return (await page.waitForFunction(() => window.shared)).jsonValue();
    }
    const before = new URLSearchParams(new URL(await share()).hash.slice(1));
    assert.equal(before.get('p'), names.join(','));
    assert.equal(before.has('r'), false);
    assert.deepEqual(requests, []);
    async function install(target) {
      await target.click('#packages');
      const greeting = row(target, names[0]);
      await greeting.getByText('Download').click();
      await greeting.getByText('Remove').waitFor();
      await target.click('#close-packages');
      assert.deepEqual(await state(target), { locks: pins, names, mounted: ['greeting', 'common'] });
    }
    await install(page);
    const other = await open(t);
    const reads = await repositories(other);
    await other.goto(await share());
    await other.getByText('2 missing', { exact: true }).waitFor();
    assert.deepEqual(await state(other), { locks: pins, names, mounted: [] });
    assert.deepEqual(reads, []);
    await install(other);
    assert.deepEqual(
      reads.filter((url) => url.includes('/git/trees/')),
      [tree('greeting', pins.greeting), tree('common', pins.common)],
    );
  });

  test('Locks: adding packages preserves the limit for unresolved pins', async (t) => {
    const locks = Object.fromEntries(Array.from({ length: 128 }, (_, i) => ['absent' + i, previous]));
    const page = await open(t, '#b=&p=absent0&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'));
    const requests = await repositories(page);
    await page.click('#packages');
    await row(page, 'common').getByText('Download').click();
    await page.locator('#package-status.failed').filter({ hasText: 'Package limit' }).waitFor();
    assert.deepEqual(
      requests.filter((url) => url.endsWith('.nim')),
      [],
    );
    assert.deepEqual(await state(page), { locks, names: ['absent0'], mounted: [] });
  });

  test('Locks: extra cached sources on another device cannot make a draft unreadable', async (t) => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    const common = row(page, 'common');
    await common.getByText('Download').click();
    await common.getByText('Remove').waitFor();
    await page.click('#close-packages');

    // The sender pinned one complete 128-package graph but had no copy of common.
    const locks = Object.fromEntries(Array.from({ length: 128 }, (_, i) => ['absent' + i, previous]));
    page.once('dialog', (dialog) => dialog.accept());
    await page.goto(
      page.url() + '#b=&p=absent0,common&r=' + Buffer.from(JSON.stringify(locks)).toString('base64url'),
    );
    await page.locator('#packages span').filter({ hasText: 'Over limit' }).waitFor();
    assert.deepEqual(await state(page), { locks, names: ['absent0', 'common'], mounted: [] });
    await setSource(page, 'echo 3');
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.equal(await source(page), 'echo 3');
    assert.deepEqual((await state(page)).locks, locks);
    await page.click('#packages');
    await page.locator('#package-status').filter({ hasText: 'More than 128' }).waitFor();
    await row(page, 'absent0').getByText('Omit').click();
    assert.deepEqual(await state(page), {
      locks: { common: previous },
      names: ['common'],
      mounted: ['common'],
    });
  });

  test('Locks: mismatched revisions require explicit replacement, including an installed dependency', async (t) => {
    const page = await open(t);
    const requests = await repositories(page);
    await page.click('#packages');
    const greeting = row(page, 'greeting'),
      common = row(page, 'common');
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    assert.deepEqual((await state(page)).locks, { greeting: previous, common: previous });
    requests.length = 0;
    assert.equal(await select(page), 2);
    assert.equal(await page.textContent('#packages span'), '2 mismatches');
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
    await page.click('#packages');
    assert.match(await greeting.textContent(), /Revision mismatch.*ccccccc.*aaaaaaa/);
    assert.deepEqual(requests, []);
    await greeting.getByText('Replace').click();
    await greeting.getByText('Remove').waitFor();
    assert.match(await common.textContent(), /Revision mismatch.*ccccccc.*bbbbbbb/);
    assert.deepEqual((await state(page)).mounted, ['greeting']);
    assert.ok(!requests.some((url) => url.includes('/common/')));
    await common.getByText('Replace').click();
    await common.getByText('Required', { exact: true }).waitFor();
    assert.deepEqual(await state(page), {
      locks: pins,
      names: ['greeting'],
      mounted: ['greeting', 'common'],
    });
    await page.reload();
    await page.waitForSelector('#run:enabled');
    assert.deepEqual(await state(page), {
      locks: pins,
      names: ['greeting'],
      mounted: ['greeting', 'common'],
    });
    await page.click('#packages');
    await greeting.getByText('Remove').click();
    await common.getByText('Download').waitFor();
    assert.deepEqual((await state(page)).locks, {});
  });

  test('Locks: replacement respects removal by another tab while downloading', async (t) => {
    const page = await open(t);
    await repositories(page);
    await page.click('#packages');
    const greeting = row(page, 'greeting');
    await greeting.getByText('Download').click();
    await greeting.getByText('Remove').waitFor();
    await select(page);
    const other = await page.context().newPage();
    await repositories(other);
    await other.goto(page.url() + '#p=greeting');
    await other.click('#packages');
    await page.route(tree('greeting', pins.greeting), async (route) => {
      await row(other, 'greeting').getByText('Remove').click();
      await row(other, 'greeting').getByText('Download').waitFor();
      await route.fallback();
    });
    await page.click('#packages');
    await greeting.getByText('Replace').click();
    await page.locator('#package-status.failed').filter({ hasText: 'changed in another tab' }).waitFor();
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
    assert.equal(await page.textContent('#packages span'), '1 missing');
  });

  test('Locks: pin jsDelivr sources and manifest, reject drift before fetching files', async (t) => {
    const page = await open(t);
    const requests = await repositories(page);
    const listing = 'https://data.jsdelivr.com/v1/packages/gh/example/greeting@HEAD?structure=flat';
    const base = 'https://cdn.jsdelivr.net/gh/example/greeting@HEAD/';
    const hash = (text, format = 'base64') =>
      require('node:crypto').createHash('sha256').update(text).digest(format);
    const manifest = 'requires "nim >= 1.6"',
      source = 'const word* = "hello"';
    const files = [];
    for (const [name, body] of [
      ['greeting.nimble', manifest],
      ['greeting.nim', source],
    ]) {
      files.push({ name: '/' + name, size: body.length, hash: hash(body) });
      await page.route(base + name, (route) => {
        requests.push(base + name);
        return route.fulfill({ headers, body });
      });
    }
    await page.route(tree('greeting', 'HEAD'), (route) => route.fulfill({ status: 403, headers }), {
      times: 1,
    });
    await page.route(listing, (route) => {
      requests.push(listing);
      return route.fulfill({ headers, json: { files } });
    });
    await page.click('#packages');
    const greeting = row(page, 'greeting'),
      download = greeting.getByText('Download');
    await download.click();
    await greeting.getByText('Remove').waitFor();
    const locks = (await state(page)).locks;
    const sorted = [
      ['greeting.nim', hash(source)],
      ['greeting.nimble', hash(manifest)],
    ];
    assert.equal(locks.greeting, 'cdn-' + hash(JSON.stringify(sorted), 'hex'));
    await greeting.getByText('Remove').click();
    await download.waitFor();
    requests.length = 0;
    await select(page, locks);
    await page.click('#packages');
    assert.match(await greeting.textContent(), /Pinned jsDelivr/);
    assert.deepEqual(requests, []);
    files[0].hash = hash('changed manifest');
    await download.click();
    await page.locator('#package-status.failed').filter({ hasText: 'jsDelivr listing changed' }).waitFor();
    assert.deepEqual(requests, [listing]);
    files[0].hash = hash(manifest);
    files.reverse();
    files.push({ name: '/README.md', hash: hash('new documentation') });
    files.push({ name: '/font.ttf', hash: hash('not previously pinned'), size: 21 });
    await download.click();
    await greeting.getByText('Remove').waitFor();
    assert.deepEqual(requests, [listing, listing, base + 'greeting.nimble', base + 'greeting.nim']);
    assert.deepEqual(await state(page), { locks, names: ['greeting'], mounted: ['greeting'] });
  });

  test('Locks: reject malformed pins, wrong Git trees and unpinned fallbacks', async (t) => {
    const page = await open(t);
    const requests = await repositories(page);
    await select(page);
    for (const bad of [
      null,
      [],
      { '../bad': previous },
      { greeting: 'HEAD' },
      { greeting: [previous] },
      { greeting: 'cdn-' + previous },
      Object.fromEntries(Array.from({ length: 129 }, (_, i) => ['lib' + i, previous])),
    ]) {
      await assert.rejects(
        page.evaluate(async (locks) => (await import(window.workspace)).validateLocks(locks), bad),
        /Invalid package revisions/,
      );
    }
    await page.click('#packages');
    const url = tree('greeting', pins.greeting);
    const download = row(page, 'greeting').getByText('Download');
    await page.route(url, (route) => route.fulfill({ headers, json: { sha: previous, tree: [] } }), {
      times: 1,
    });
    await download.click();
    await page.locator('#package-status.failed').filter({ hasText: 'different revision' }).waitFor();
    await page.route(url, (route) => route.fulfill({ status: 403, headers }), { times: 1 });
    await download.click();
    await page.locator('#package-status.failed').filter({ hasText: 'HTTP 403' }).waitFor();
    const listing = `https://data.jsdelivr.com/v1/packages/gh/example/greeting@${pins.greeting}?structure=flat`;
    assert.deepEqual(requests, [registry, listing, listing]);
    assert.deepEqual(await state(page), { locks: pins, names: ['greeting'], mounted: [] });
  });
};
