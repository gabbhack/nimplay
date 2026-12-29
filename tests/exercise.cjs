const { test, assert } = require('./fixtures.cjs');
const { embed } = require('./sdk-fixtures.cjs');

test('Exercises: Check uses the fixed sample, Run uses the reader input, edits invalidate comparisons', async (t) => {
  const { page, seen } = await embed(
    t,
    '<nim-play editable><pre>echo stdin.readLine()</pre><template data-stdin>World&#10;</template><template data-expected>Hello World&#10;</template></nim-play>',
  );
  const button = (name) => page.getByRole('button', { name, exact: true });
  const result = page.locator('[part=comparison]');
  const input = page.getByLabel('Standard input');
  await input.fill('Reader\n');
  assert.equal(seen.length, 1);
  await button('Run').click();
  await page.getByRole('status').filter({ hasText: 'Exit code 0' }).waitFor();
  assert.equal(await page.textContent('[part=stdout]'), 'Reader\n');
  assert.equal(await result.isVisible(), false);
  await button('Check').click();
  await result.filter({ hasText: 'First difference' }).waitFor();
  assert.match(await result.textContent(), /Input "World\\n".*Expected "Hello World\\n".*Actual "World\\n"/s);
  assert.equal(await input.inputValue(), 'Reader\n');
  await button('Edit').click();
  await page.getByLabel('Source').fill('echo "Hello ", stdin.readLine()');
  assert.equal(await result.isVisible(), false);
  await button('Check').click();
  await result.filter({ hasText: 'Matches' }).waitFor();
  await button('Reset').click();
  assert.equal(await input.inputValue(), 'World\n');
  assert.equal(await result.isVisible(), false);
  assert.equal(await page.textContent('pre'), 'echo stdin.readLine()');
});

test('Exercises: empty output, Unicode, a missing final LF and a timeout stay local to each example', async (t) => {
  const example = (source, expected) =>
    '<nim-play editable><pre>' +
    source +
    '</pre><template data-expected>' +
    expected +
    '</template></nim-play>';
  const { page } = await embed(t, example('discard', '') + example('echo "世界"', '世界'), { clock: true });
  const a = page.locator('nim-play-controls').first();
  const b = page.locator('nim-play-controls').last();
  const check = (scope) => scope.getByRole('button', { name: 'Check' }).click();
  const status = (scope, text) => scope.getByRole('status').filter({ hasText: text }).waitFor();
  await check(a);
  await status(a, /Matches expected output/);
  await check(b);
  await status(b, /First difference on line 1/);
  assert.match(await b.locator('[part=comparison]').textContent(), /Expected "世界".*Actual "世界\\n"/s);
  await b.getByRole('button', { name: 'Edit' }).click();
  const editor = b.getByLabel('Source');
  await editor.fill('stdout.write "世界"');
  await check(b);
  await status(b, /Matches expected output/);
  await editor.fill('while true: discard');
  await check(b);
  await status(b, /Running/);
  await page.clock.fastForward(30000);
  await status(b, /timed out/);
  assert.equal(await b.locator('[part=comparison]').isVisible(), false);
  assert.equal(await a.locator('[part=comparison]').isVisible(), true);
});
