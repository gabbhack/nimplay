const { test, assert } = require('./fixtures.cjs');
const { embed } = require('./sdk-fixtures.cjs');

const host = 'nim-play-controls';
const fence = '<pre><code class="language-nim">echo 42</code></pre>';

// Local captures of "echo 42". Class-only markup keeps the article's style-src 'none'.
// Inline styles removed. Prism and highlight.js tokens use standard pre/code wrappers.
const captures = [
  [
    'Hugo 0.172.4 / Chroma (classes)',
    '<div class="highlight"><pre tabindex="0" class="chroma"><code class="language-nim" data-lang="nim"><span class="line"><span class="cl"><span class="n">echo</span> <span class="mi">42</span>\n</span></span></code></pre></div>',
    'echo 42\n',
  ],
  [
    'Jekyll layout / Kramdown GFM 2.5.0 / Rouge 5.1.0 (classes)',
    '<div class="language-nim highlighter-rouge"><div class="highlight"><pre class="highlight"><code><span class="n">echo</span> <span class="mi">42</span>\n</code></pre></div></div>',
    'echo 42\n',
  ],
  [
    'MkDocs 1.6.1 / Pygments 2.21.0 (codehilite)',
    '<div class="codehilite"><pre><span></span><code><span class="n">echo</span><span class="w"> </span><span class="mi">42</span>\n</code></pre></div>',
    null,
  ],
  [
    'VitePress 1.6.4 / Shiki (github-light and github-dark)',
    '<div class="language-nim vp-adaptive-theme"><button title="Copy Code" class="copy"></button><span class="lang">nim</span><pre class="shiki shiki-themes github-light github-dark vp-code" tabindex="0"><code><span class="line"><span>echo</span><span> 42</span></span></code></pre></div>',
    'echo 42',
  ],
  [
    'Docusaurus 3.9.2 (classic)',
    '<div class="language-nim codeBlockContainer_Ckt0 theme-code-block"><div class="codeBlockContent_QJqH"><pre tabindex="0" class="prism-code language-nim codeBlock_bY9V thin-scrollbar"><code class="codeBlockLines_e6Vv"><span class="token-line"><span class="token plain">echo </span><span class="token number">42</span><br></span></code></pre></div></div>',
    'echo 42\n',
  ],
  [
    'Docusaurus 3.9.2 (classic with showLineNumbers)',
    '<div class="language-nim codeBlockContainer_Ckt0 theme-code-block"><div class="codeBlockContent_QJqH"><pre tabindex="0" class="prism-code language-nim codeBlock_bY9V thin-scrollbar"><code class="codeBlockLines_e6Vv codeBlockLinesWithNumbering_o6Pm"><span class="token-line codeLine_lJS_"><span class="codeLineNumber_Tfdd"></span><span class="codeLineContent_feaV"><span class="token plain">echo </span><span class="token number">42</span></span><br></span></code></pre></div></div>',
    null,
  ],
  [
    'Prism 1.30.0 (classes)',
    '<pre class="language-nim"><code class="language-nim">echo <span class="token number">42</span>\n</code></pre>',
    'echo 42\n',
  ],
  [
    'highlight.js 11.13.0 (classes)',
    '<pre><code class="hljs lang-nim">echo <span class="hljs-number">42</span>\n</code></pre>',
    'echo 42\n',
  ],
  [
    'nim doc 2.4.4 (default)',
    '<pre class="listing"><span class="Identifier">echo</span> <span class="DecNumber">42</span></pre>',
    null,
  ],
  [
    'explicit nim doc',
    '<nim-play editable><pre class="listing"><span class="Identifier">echo</span> <span class="DecNumber">42</span></pre></nim-play>',
    'echo 42',
  ],
  [
    'plain code',
    '<pre data-lang="nim"><code><span></span>\n\ufeff\té &lt; &amp;lt;\r\n😀&#13;2<br>\n</code></pre>',
    '\n\ufeff\té < &lt;\n😀\n2\n\n',
  ],
];

test('Embed: generator layouts preserve source bytes, tokens and host actions', async (t) => {
  const { page, seen } = await embed(
    t,
    captures.map(([, html]) => '<section>' + html + '</section>').join(''),
  );
  await page.evaluate(() => {
    const button = document.querySelector('button');
    button.textContent = 'Copy';
    button.onclick = () => {
      button.textContent = 'Copied';
    };
  });
  const sections = page.locator('section');
  for (const [i, [label, , expected]] of captures.entries()) {
    const section = sections.nth(i);
    assert.equal(await section.locator(host).count(), expected === null ? 0 : 1, label);
    if (expected === null) continue;
    const pre = section.locator('pre');
    const before = await pre.innerHTML();
    await section.getByRole('button', { name: 'Edit' }).click();
    assert.equal(await section.getByLabel('Source').inputValue(), expected, label);
    await section.getByRole('button', { name: 'Reset' }).click();
    assert.equal(await pre.innerHTML(), before);
  }
  await page.locator('section button:not([part])').click();
  assert.equal(await page.textContent('section button:not([part])'), 'Copied');
  assert.equal(seen.length, 1);
});

test('Embed: conflicting, ambiguous, editable or excluded blocks remain static', async (t) => {
  const { page } = await embed(
    t,
    [
      '<div data-nimplay-ignore>' + fence + '<nim-play>' + fence + '</nim-play></div>',
      '<div contenteditable>' + fence + '</div>',
      '<div hidden>' + fence + '</div>',
      '<template>' + fence + '</template>',
      '<div class="language-nim"><div><pre><code>echo 1</code></pre></div></div>',
      '<div class="language-nim"><pre><code>echo 1</code></pre><pre><code>echo 2</code></pre></div>',
      '<div class="language-python">' + fence + '</div>',
      '<pre data-lang="js"><code class="language-nim">echo 1</code></pre>',
      ...[
        'echo 1<code>echo 2</code>',
        '<span data-nimplay-ignore>echo</span> 1',
        '<span contenteditable>1</span>',
        '<span class="ln">1</span>echo 1',
        '<a>echo 1</a>',
        '<button>Copy</button>echo 1',
      ].map((code) => '<pre class="lang-nim"><code>' + code + '</code></pre>'),
      '<pre class="lang-nim">text<code>echo 1</code></pre>',
      '<nim-play>' + fence + fence + '</nim-play>',
    ].join(''),
  );
  assert.equal(await page.locator(host).count(), 0);
});

test('Embed: foreign nim-play retains its entire subtree', async (t) => {
  const { page } = await embed(t, '<nim-play>' + fence + '</nim-play>' + fence, {
    init: () => customElements.define('nim-play', class Foreign extends HTMLElement {}),
  });
  assert.equal(await page.evaluate(() => customElements.get('nim-play').name), 'Foreign');
  assert.equal(await page.locator(host).count(), 1);
  assert.equal(await page.locator('nim-play ' + host).count(), 0);
});

test('Embed: explicit-only mode waits for late children and observes template content', async (t) => {
  const { page, seen } = await embed(t, fence, { attrs: 'data-auto="false"' });
  await page.evaluate(() => document.body.append(document.createElement('nim-play')));
  assert.equal(await page.locator(host).count(), 0);
  await page.evaluate(() =>
    document
      .querySelector('nim-play')
      .insertAdjacentHTML('beforeend', '<pre><span><code>echo 1</code></span></pre>'),
  );
  const input = page.getByLabel('Standard input');
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.getByRole('button', { name: 'Edit' }).count(), 0);
  await page.evaluate(() =>
    document
      .querySelector('nim-play')
      .insertAdjacentHTML('beforeend', '<template data-stdin>World&#10;</template>'),
  );
  assert.equal(await input.inputValue(), 'World\n');
  await input.fill('reader edit');
  await page.getByRole('button', { name: 'Reset' }).click();
  assert.equal(await input.inputValue(), 'World\n');
  await page.evaluate(() => {
    document.querySelector('template').content.firstChild.data = '  &lt;\t\n\n';
  });
  assert.equal(await input.inputValue(), '  &lt;\t\n\n');
  await page.evaluate(() => document.querySelector('template').content.append(document.createElement('b')));
  assert.match(await page.getByRole('status').textContent(), /text only/);
  assert.equal(await page.getByRole('button', { name: 'Run' }).count(), 0);
  await page.evaluate(() => document.querySelector('template').content.querySelector('b').remove());
  assert.equal(await input.inputValue(), '  &lt;\t\n\n');
  assert.equal(await page.locator(host).count(), 1);
  assert.equal(seen.length, 1);
});

test('Embed: moves and token changes retain edits while source and option changes invalidate them', async (t) => {
  const { page } = await embed(t, '<section>' + fence + '</section><article></article>');
  await page.getByRole('button', { name: 'Edit' }).click();
  const source = page.getByLabel('Source');
  await source.fill('echo 99');
  await page.evaluate(() => {
    document.querySelector('article').append(document.querySelector('pre'));
    document.querySelector('code').innerHTML = '<span class="keyword">echo</span> 42';
  });
  assert.equal(await source.inputValue(), 'echo 99');
  assert.equal(await page.locator('article ' + host).count(), 1);
  await page.evaluate(() => {
    document.querySelector('code').textContent = 'echo 100';
  });
  assert.equal(await source.count(), 0);
  assert.equal(await page.locator('pre').isVisible(), true);
  await page.getByRole('button', { name: 'Edit' }).click();
  assert.equal(await source.inputValue(), 'echo 100');
  await page.evaluate(() => document.querySelector('article').setAttribute('data-nimplay-ignore', ''));
  assert.equal(await page.locator(host).count(), 0);
  assert.equal(await page.locator('pre').isVisible(), true);
  await page.evaluate(() => document.querySelector('article').removeAttribute('data-nimplay-ignore'));
  assert.equal(await page.locator(host).count(), 1);
});

test('Embed: replacing a pre during Edit restores only the visibility owned by Embed', async (t) => {
  const { page, seen } = await embed(
    t,
    '<article>' +
      fence +
      '</article><nim-play editable>' +
      fence +
      '</nim-play>' +
      fence.replace('<pre>', '<pre hidden>') +
      fence.replace('<pre>', '<pre hidden="until-found">'),
  );
  for (const selector of ['article', 'nim-play']) {
    const section = page.locator(selector);
    const pre = section.locator('pre');
    await section.getByRole('button', { name: 'Edit' }).click();
    assert.equal(await pre.isVisible(), false);
    await pre.evaluate((original) => {
      window.original = original;
      original.replaceWith(original.cloneNode(true));
    });
    assert.equal(await pre.isVisible(), true);
    assert.equal(await page.evaluate(() => window.original.outerHTML), fence);
    assert.equal(await section.locator(host).count(), 1);
    await section.getByRole('button', { name: 'Edit' }).click();
    assert.equal(await section.getByLabel('Source').inputValue(), 'echo 42');
    await section.getByRole('button', { name: 'Reset' }).click();
    assert.equal(await pre.evaluate((el) => el.outerHTML), fence);
  }
  assert.equal(await page.locator(host).count(), 2);
  await page.locator('article').getByRole('button', { name: 'Edit' }).click();
  await page.locator('article pre').evaluate((original) => {
    const replacement = original.cloneNode(true);
    replacement.setAttribute('hidden', 'until-found');
    original.replaceWith(replacement);
  });
  assert.equal(await page.locator('article ' + host).count(), 0);
  assert.deepEqual(
    await page.locator('pre[hidden]').evaluateAll((nodes) => nodes.map((el) => el.getAttribute('hidden'))),
    ['until-found', '', 'until-found'],
  );
  assert.equal(seen.length, 1);
});

test('Embed: unsupported modes are explained without execution', async (t) => {
  const { page, seen } = await embed(
    t,
    '<nim-play theme="invalid">' +
      fence +
      '</nim-play><nim-play mode="future">' +
      fence +
      '</nim-play><pre flags="future"><code data-lang="nim">echo 1</code></pre>',
  );
  assert.equal(await page.getByRole('status').filter({ hasText: 'Unsupported' }).count(), 3);
  assert.equal(await page.getByRole('button', { name: 'Run' }).count(), 0);
  assert.equal(seen.length, 1);
});
