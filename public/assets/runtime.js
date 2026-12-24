const maxCases = 16, maxLength = 16384;

// One plain stdin entry, or a list of tests (including expected empty output).
export function validateInputs(cases = []) {
  const valid = value => typeof value === 'string' && value.length <= maxLength;
  if (!Array.isArray(cases) || cases.length > maxCases ||
      cases.some(item => !valid(item?.input) ||
        !(valid(item.expected) || (cases.length === 1 && item.expected === undefined)))) {
    throw Error('Invalid input or test cases.');
  }
  return cases;
}

export function initInput(revised) {
  const button = document.querySelector('#input');
  const panel = document.createElement('div');
  panel.id = 'program-input';
  panel.innerHTML = `
    <div class="input-tools">
      <strong>stdin · Nim only</strong>
      <label><input id="test-mode" type="checkbox"> Test cases</label>
      <div class="spacer"></div><button id="add-case">+ Add case</button>
    </div>
    <div id="inputs"></div>`;
  document.querySelector('#editor').after(panel);
  const tests = panel.querySelector('#test-mode');
  const rows = panel.querySelector('#inputs');
  const add = panel.querySelector('#add-case');

  function show(visible) {
    panel.hidden = !visible;
    button.setAttribute('aria-expanded', visible);
    if (visible) rows.querySelector('textarea').focus();
  }
  function refresh() {
    add.hidden = !tests.checked;
    add.disabled = rows.childElementCount >= maxCases;
    panel.classList.toggle('testing', tests.checked);
    button.classList.toggle('active', tests.checked || !!rows.querySelector('textarea').value);
  }
  function append({ input = '', expected = '' } = {}) {
    const row = document.createElement('div');
    row.innerHTML = `
      <textarea aria-label="Input" placeholder="Input" spellcheck="false"></textarea>
      <textarea aria-label="Expected output" placeholder="Expected output" spellcheck="false"></textarea>
      <button aria-label="Remove case" title="Remove case"><svg><use href="#close"/></svg></button>`;
    const [stdin, output, remove] = row.children;
    stdin.maxLength = output.maxLength = maxLength;
    stdin.value = input;
    output.value = expected;
    remove.onclick = () => {
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      next.firstElementChild.focus();
      refresh();
      revised();
    };
    rows.append(row);
    return stdin;
  }
  function reset(cases = []) {
    show(false);
    rows.replaceChildren();
    tests.checked = cases[0]?.expected !== undefined;
    if (cases.length) cases.forEach(append);
    else append();
    refresh();
  }
  function snapshot() {
    if (!tests.checked) {
      const input = rows.firstElementChild.firstElementChild.value;
      return input ? [{ input }] : [];
    }
    return [...rows.children].map(({ children: [input, expected] }) =>
      ({ input: input.value, expected: expected.value }));
  }
  button.onclick = () => show(panel.hidden);
  panel.oninput = () => { refresh(); revised(); };
  add.onclick = () => { append().focus(); refresh(); revised(); };
  reset();
  return { snapshot, reset };
}

function inspect({ wasm, imports, exports }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'wasm-info';
  dialog.setAttribute('aria-label', 'WebAssembly imports and exports');
  dialog.innerHTML = `
    <div class="toolbar"><h2></h2><div class="spacer"></div>
      <button aria-label="Close"><svg><use href="#close"/></svg></button>
    </div>
    <div class="symbols-list"><strong>Imports</strong><pre></pre><strong>Exports</strong><pre></pre></div>`;
  dialog.querySelector('h2').textContent = `WebAssembly · ${wasm.size.toLocaleString()} bytes`;
  const [inputs, outputs] = dialog.querySelectorAll('pre');
  inputs.textContent = imports.map(i => `${i.kind}  ${i.module}.${i.name}`).join('\n') || 'None';
  outputs.textContent = exports.map(e => `${e.kind}  ${e.name}`).join('\n') || 'None';
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function caseResults(cases) {
  const table = document.createElement('table');
  table.className = 'case-results';
  table.innerHTML = '<thead><tr><th>Input</th><th>Expected</th><th>Actual</th><th>Status</th></tr></thead><tbody></tbody>';
  const normalize = value => value.replace(/\r\n/g, '\n').replace(/\n$/, '');
  for (const { input, expected, actual, code, escaped, trap } of cases) {
    const row = table.tBodies[0].insertRow();
    for (const value of [input, expected, actual]) row.insertCell().textContent = value;
    const pass = !code && !escaped && normalize(expected) === normalize(actual);
    const status = row.insertCell();
    status.className = pass ? 'pass' : 'fail';
    status.textContent = trap ? 'Trap' : code ? `Exit ${code}` : escaped ? 'Non-UTF-8' : pass ? 'Pass' : 'Fail';
  }
  return table;
}

export function renderRuntime(el, result) {
  el.querySelector('.wasm-bar')?.remove();
  el.querySelector('.case-results')?.remove();
  if (!result?.wasm && !(result?.linux && result.compiled)) return;
  const { wasm, compileMs, runMs, cases } = result;
  const bar = document.createElement('div');
  bar.className = 'wasm-bar';
  bar.innerHTML = `
    <button class="download-wasm">Download WASM</button>
    <button class="inspect-wasm" title="View imports and exports" aria-haspopup="dialog"></button>
    <div class="spacer"></div><span></span>`;
  if (result.linux) {
    bar.querySelectorAll('button').forEach(button => button.remove());
    bar.prepend('Linux ARM64 · TinyCC');
  } else {
    const [download, details] = bar.querySelectorAll('button');
    download.onclick = () => {
      const link = document.createElement('a');
      link.download = 'main.wasm';
      link.href = URL.createObjectURL(wasm);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    details.textContent = `${(wasm.size / 1024).toFixed(1)} KiB ▾`;
    details.setAttribute('aria-label', `View imports and exports, ${wasm.size} bytes`);
    details.onclick = () => inspect(result);
  }
  const time = ms => ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms.toFixed(1) + ' ms';
  bar.querySelector('span').textContent = 'Compile ' + time(compileMs) +
    (runMs === undefined ? '' : ' · Run ' + time(runMs));
  if (result.inputIgnored) bar.append('Nimony does not support stdin or test cases.');
  const output = el.querySelector('.output');
  output.before(bar);
  if (cases) output.append(caseResults(cases));
}
