const assert = require('node:assert/strict');

module.exports = ({ test, open, packages }) => {
  const nim = packages.filter(pkg => pkg.engine === 'Nim');
  test('explorer highlighting preserves source text and leaves check results plain', async t => {
    const page = await open(t);
    const samples = {
      macro: ['inc counter, 1', '.cm-builtin'],
      arc: ['`=destroy`(words)', '.cm-def'],
      ast: ['Ident "words"', '.cm-keyword'],
      typed: ['Sym "words" : seq[string]', '.cm-type'],
      wat: ['(func $test (result i32) i32.const 0)', '.cm-type'],
      check: ['Check passed.\n', null],
    };
    await page.evaluate(async samples => {
      const { highlight } = await import(window.workspace || './assets/highlight.js');
      const root = document.querySelector('.output');
      for (const [format, [text]] of Object.entries(samples)) {
        const code = document.createElement('code');
        code.id = 'sample-' + format;
        code.textContent = text;
        root.append(code);
        highlight(code, format, root);
      }
    }, samples);
    for (const [format, [text, token]] of Object.entries(samples)) {
      const code = page.locator('#sample-' + format);
      if (token) await code.locator(token).first().waitFor();
      else assert.equal(await code.locator('span').count(), 0);
      assert.equal(await code.textContent(), text);
    }
  });

  test('Nim explorers use the selected frontend and separate diagnostics from reports',
    { skip: !nim.length }, async t => {
      const page = await open(t);
      const seen = new Set();
      for (const { id, formats } of nim) {
        for (const format of ['ast', 'typed', 'macro', 'arc', 'check']) assert.ok(formats.includes(format), id);
        const series = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : id;
        if (seen.has(series)) continue;
        seen.add(series);
        const reports = await page.evaluate(async id => {
          const { catalog } = await import(window.workspace || './assets/compilers.js');
          const compiler = (await catalog(() => {})).find(item => item.id === id);
          const source = `import std/macros, example
macro twice(x: untyped): untyped =
  result = quote do: (\`x\` + \`x\`)
{.warning: "example warning".}
static: echo "compiler log"
let number = initial
let upper = 0xffffffffffffffff'u64
proc demo(n: int) =
  var words = @["first", $n]
  echo words
demo(twice(number))
quit(21)`;
          const results = {};
          for (const format of ['ast', 'typed', 'macro', 'arc', 'check']) {
            results[format] = await compiler.start(source, format, '-d:sample', {
              modules: [['example.nim', 'when defined(sample):\n  const initial* = 21']],
              target: format === 'macro' ? 'twice' : 'demo',
            });
            if (compiler.error) throw Error(compiler.error);
          }
          return results;
        }, id);
        for (const [format, result] of Object.entries(reports)) {
          const label = `${id} ${format}`;
          assert.equal(result.code, 0, `${label}: ${result.stderr} ${JSON.stringify(result.diagnostics)}`);
          assert.equal(result.stderr, format === 'ast' ? '' : 'compiler log\n', label);
          if (format !== 'ast') assert.match(result.diagnostics[0].message, /example warning/, label);
        }
        assert.match(reports.ast.output, /Ident "number"/, id);
        assert.match(reports.typed.output, /Sym "number" : int/, id);
        for (const tree of [reports.ast, reports.typed]) {
          assert.match(tree.output, /UInt64Lit 18446744073709551615\b/, id);
        }
        assert.match(reports.macro.output, /number \+ number/, id);
        assert.match(reports.arc.output, /--expandArc: demo[\s\S]*=destroy/, id);
        assert.equal(reports.check.output, 'Check passed.\n', id);
      }
    });

  test('AST parses without resolving names and incomplete reports never signal success',
    { skip: !nim.length }, async t => {
      const page = await open(t);
      const [tree, failed, missing, invalid, stopped] = await page.evaluate(async id => {
        const { catalog } = await import(window.workspace || './assets/compilers.js');
        const compiler = (await catalog(() => {})).find(item => item.id === id);
        const bad = 'echo undefinedName';
        return [
          await compiler.start(bad, 'ast'),
          await compiler.start(bad, 'check'),
          await compiler.start('echo 1', 'arc', '', { target: 'unused' }),
          await compiler.start('echo 1', 'macro', '', { target: '--define:release' }),
          await compiler.start('static: quit(0)', 'typed'),
        ];
      }, nim[0].id);
      assert.match(tree.output, /Ident "undefinedName"/);
      assert.match(failed.diagnostics[0].message, /undefinedName/);
      assert.match(missing.stderr, /No expansion found/);
      assert.match(invalid.stderr, /macro or procedure name/);
      for (const result of [failed, missing, invalid, stopped]) {
        assert.equal(result.code, 1);
        assert.equal(result.output, '');
      }
    });
};
