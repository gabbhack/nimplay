module.exports = ({ test, assert, open, nimony, run, setSource, addFile, fileTab }) => {
  const options = { skip: !nimony };

  test('Packages: Nimony checks includes and initializes each active module once', options, async (t) => {
    const page = await open(t, '#v=' + nimony.id);
    const { checked, ran } = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nimony');
      const source =
        'import std/syncio, lib/second\nimport "pkg/моя папка/first" as first\necho first.left + right';
      const files = {
        'моя папка/first.nim': 'from ../lib/shared import value\ninclude ./part',
        'моя папка/part.nim': 'const left* = value',
        'lib/second.nim': `when defined(feature):
  import ./shared
  const right* = shared.value
else:
  import ./unused`,
        'lib/shared.nim': 'import std/syncio\nwhen isMainModule: bad()\necho "once"\nconst value* = 21',
        'lib/unused.nim': 'import std/syncio\necho "unused"',
      };
      const project = {
        modules: [['std/syncio.nim', 'bad()']],
        packages: [
          {
            name: 'kit',
            files: Object.entries(files).map(([path, text]) => ({ path, data: new Blob([text]) })),
          },
        ],
      };
      const checked = await compiler.start(source, 'check', '-d:feature', project);
      const ran = await compiler.start(source, 'run', '-d:feature -d:release', project);
      return { checked, ran };
    });
    assert.equal(checked.code, 0, JSON.stringify(checked));
    assert.equal(checked.output, 'Check passed.\n');
    assert.equal(ran.code, 0, JSON.stringify(ran));
    assert.equal(ran.output, 'once\n42\n');
  });

  test('Packages: Nimony follows conditional imports in project and package modules', options, async (t) => {
    const page = await open(t, '#v=' + nimony.id);
    const results = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nimony');
      const project = {
        packages: [
          {
            name: 'kit',
            files: [
              { path: 'kit.nim', data: new Blob(['when not isMainModule:\n  import part\n  export part']) },
              { path: 'part.nim', data: new Blob(['const value* = 42']) },
              { path: 'unsupported.nim', data: new Blob(['malformed()']) },
            ],
          },
        ],
      };
      return [
        await compiler.start(
          'when not declared(NimVersion): import pkg/kit\nlet x = value',
          'check',
          '',
          project,
        ),
        await compiler.start(
          'const disabled = false\nwhen disabled: import unsupported',
          'check',
          '',
          project,
        ),
      ];
    });
    for (const result of results) assert.equal(result.code, 0, JSON.stringify(results));
  });

  test('Packages: Nimony reports missing, ambiguous, cyclic and plugin imports', options, async (t) => {
    const page = await open(t, '#v=' + nimony.id);
    const { missing, ambiguous, cycle, self, plugin, stdInclude } = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const compiler = (await catalog(() => {})).find((p) => p.engine === 'Nimony');
      const check = (source, project) => compiler.start(source, 'check', '', project);
      const missing = await check('import pkg/common', { modules: [['common.nim', 'discard']] });
      const ambiguous = await check('import common', {
        packages: ['alpha', 'beta'].map((name) => ({
          name,
          files: [{ path: 'common.nim', data: new Blob(['discard']) }],
        })),
      });
      const cycle = await check('import a', {
        modules: [
          ['a.nim', 'import b'],
          ['b.nim', 'import a'],
        ],
      });
      const plugin = await check('template dummy(n: int): untyped {.plugin: "warning".}', {
        modules: [['warning.nim', 'discard']],
      });
      const self = await check('import main');
      const stdInclude = await check('include std/math');
      return { missing, ambiguous, cycle, self, plugin, stdInclude };
    });
    function error(result) {
      assert.equal(result.code, 1, JSON.stringify(result));
      return [result.stderr, ...result.diagnostics.map((item) => item.message)].join('\n');
    }
    assert.match(error(missing), /cannot open file.*pkg\/common/i);
    const conflict = error(ambiguous);
    assert.match(conflict, /ambigu/i);
    assert.match(conflict, /alpha\/common\.nim/);
    assert.match(conflict, /beta\/common\.nim/);
    assert.match(error(cycle), /cycl/i);
    assert.match(error(self), /cycl.*main\.nim/i);
    assert.match(error(plugin), /compiler plugins are unsupported.*warning\.nim/i);
    assert.match(error(stdInclude), /cannot include.*std\/math/i);
  });

  test('Packages: Nimony links diagnostics to the nested project module', options, async (t) => {
    const page = await open(t, '#v=' + nimony.id + '&f=check');
    await setSource(page, 'import lib/broken');
    await addFile(page, 'lib/broken', 'let x = unknownName');
    await fileTab(page, 'main.nim').click();
    await run(page, 1);
    const issue = page.locator('button.issue').first();
    assert.match(await issue.textContent(), /^lib\/broken\.nim:1:9 Error: .*unknownName/);
    assert.equal(await page.textContent('#file-tabs [aria-pressed=true]'), 'lib/broken.nim');
    assert.match(await page.textContent('#diagnostic span'), /lib\/broken\.nim:1:9/);
  });

  test('Packages: Nimony preserves single-file runs on older bridges', options, async (t) => {
    const page = await open(t, '#v=' + nimony.id);
    const entry = structuredClone(nimony);
    delete entry.bridgeVersion;
    await page.route('**/compilers/index.json', (route) => route.fulfill({ json: [entry] }));
    const { single, local, external } = await page.evaluate(async () => {
      const { catalog } = await import(window.workspace);
      const [compiler] = await catalog(() => {});
      const single = await compiler.start('import std/syncio\necho 42');
      const local = await compiler.start('import kit', 'check', '', { modules: [['kit.nim', 'discard']] });
      const external = await compiler.start('import kit', 'check', '', {
        packages: [{ name: 'kit', files: [{ path: 'kit.nim', data: new Blob(['discard']) }] }],
      });
      return { single, local, external };
    });
    assert.equal(single.output, '42\n', single.stderr);
    for (const result of [local, external]) {
      assert.equal(result.code, 1);
      assert.match(result.stderr, /Nimony build does not support project modules or packages/i);
    }
  });
};
