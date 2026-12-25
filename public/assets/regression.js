import { downloadSize, mb } from './compilers.js?v=13';

// Each probe receives whether the result differs from the oldest version.
function* bisect(count) {
  let low = 0, high = count - 1;
  yield low;
  if (!(yield high)) return;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (yield mid) high = mid;
    else low = mid;
  }
}

function estimate(range, format, binary) {
  const panes = range.map(compiler => ({ compiler, format }));
  if (!binary) return `${range.length} versions · ${mb(downloadSize(panes))} to download`;

  // Try each possible boundary. downloadSize counts a shared SDK only once.
  let bytes = 0, count = 0;
  for (let first = 1; first < range.length; first++) {
    const path = [], search = bisect(range.length);
    for (let step = search.next(); !step.done; step = search.next(step.value >= first)) {
      path.push(panes[step.value]);
    }
    count = Math.max(count, path.length);
    bytes = Math.max(bytes, downloadSize(path));
  }
  return `${range.length} versions · Up to ${count} checks · Up to ${mb(bytes)} to download`;
}

function outcome(result, compare) {
  const { compiled, code, output, cases, stderr, diagnostics } = result;
  if (result.truncated) throw Error(stderr.trim());
  if (compare === 'check' ? code !== 0 : !compiled) {
    const issue = diagnostics.find(item => item.level === 'Error');
    const reason = issue ? `${issue.file}:${issue.line}:${issue.column} ${issue.message}` : stderr.trim();
    return { value: 'Compilation failed', detail: reason };
  }
  if (compare === 'check') return { value: 'Passed' };
  if (compare === 'wasm') return { value: 'Built' };
  // Compare cases individually. Concatenation can hide changes at case boundaries.
  if (compare === 'exit') {
    if (result.trap) return { value: 'Trap: ' + result.trap };
    return { value: 'Exit ' + JSON.stringify(cases ? cases.map(c => c.trap || c.code) : code) };
  }
  const exact = (text, escaped) => escaped ? { bytes: text } : text;
  return { value: JSON.stringify(cases ? cases.map(c => exact(c.actual, c.escaped)) : exact(output, result.escaped)) };
}

function block(text, language = '') {
  let fence = '```';
  for (const [ticks] of text.matchAll(/`{3,}/g)) {
    if (ticks.length >= fence.length) fence = ticks + '`';
  }
  return `${fence}${language}\n${text}\n${fence}`;
}

function markdown({ input, range, comparison, binary, rows, summary }, link) {
  const { source, modules, flags, packages, cases } = input;
  const first = rows.findIndex(row => row?.changed);
  // A share link has room for six panes. For longer ranges open the two
  // neighbours at the change, keeping the project captured at scan start.
  if (range.length > 6 && first > 0 && rows[first - 1]) {
    const url = new URL(link);
    const params = new URLSearchParams(url.hash.slice(1));
    params.set('v', [range[first - 1].id, range[first].id].join(','));
    // Only the devel endpoint carries a per-pane revision in the report link.
    if (!range[first].revision) params.delete('o');
    url.hash = params;
    link = url.href;
  }
  const lines = [
    `## Nim · ${comparison}`,
    summary,
    `[Open in NimPlay](<${link}>)`,
    `In **Find regression**, select Nim ${range[0].id} through ${range.at(-1).id}, ` +
      `**${comparison}**, and **${binary ? 'Binary search' : 'Linear scan'}**. Start the scan.`,
    `**Flags** ${flags || 'Default'}`,
  ];
  if (range.at(-1).revision) lines.push('**Nim devel** ' + range.at(-1).revision);
  if (binary) lines.push('Binary search assumes a monotone change. Intermediate versions can be skipped.');
  if (packages.length) lines.push('**Packages** ' + packages.map(p => p.name + (p.sha ? '@' + p.sha : '')).join(', '));
  if (cases.length) lines.push('### Program input', block(JSON.stringify(cases, null, 2), 'json'));
  for (const [name, text] of [['main.nim', source], ...modules]) lines.push('### ' + name, block(text, 'nim'));
  lines.push('### Checked versions', block(rows.filter(Boolean).map(row =>
    `Nim ${row.id}  ${row.label}  ${row.text}`).join('\n')));
  return lines.join('\n\n');
}

export function initRegression({ compilers, snapshot, issueLink, copy, notice }) {
  const versions = compilers.filter(c => c.engine === 'Nim' && !c.revision).reverse();
  const devel = compilers.find(c => c.id === 'devel');
  if (devel) versions.push(devel);
  const checks = versions.filter(c => c.formats.includes('check'));
  const button = document.querySelector('#regression');
  const dialog = document.createElement('dialog');
  dialog.id = 'regression-dialog';
  dialog.setAttribute('aria-labelledby', 'regression-title');
  dialog.innerHTML = `
    <div class="toolbar"><h2 id="regression-title">Find regression</h2><div class="spacer"></div>
      <button aria-label="Close"><svg><use href="#close"/></svg></button>
    </div>
    <div class="regression-body">
      <div class="regression-options">
        <label>From Nim<select id="regression-from" autofocus></select></label>
        <label>To Nim<select id="regression-to"></select></label>
        <label>Compare<select id="regression-compare">
          <option value="check">Nim Check</option>
          <option value="wasm">Compilation</option>
          <option value="exit">Exit code</option>
          <option value="stdout">stdout</option>
        </select></label>
        <label>Search<select id="regression-mode" aria-describedby="regression-help">
          <option value="linear">Linear scan</option>
          <option value="binary">Binary search</option>
        </select></label>
      </div>
      <p id="regression-help"></p>
      <div id="regression-size" role="status"></div>
      <table hidden aria-label="Checked versions">
        <thead><tr><th>Nim</th><th>Vs. first</th><th>Result</th></tr></thead><tbody></tbody>
      </table>
    </div>
    <footer>
      <strong id="regression-status" role="status"></strong>
      <button id="regression-copy" disabled><svg><use href="#copy"/></svg>Copy GitHub issue</button>
      <button id="regression-start">Start scan</button>
    </footer>`;
  document.body.append(dialog);
  const controls = dialog.querySelectorAll('select');
  const [from, to, compare, mode] = controls;
  const [close, issue, start] = dialog.querySelectorAll('button');
  const size = dialog.querySelector('#regression-size'), help = dialog.querySelector('#regression-help');
  const status = dialog.querySelector('#regression-status');
  const table = dialog.querySelector('table'), body = table.tBodies[0];
  let available, range, current;

  function options() {
    available = compare.value === 'check' ? checks : versions;
    for (const select of [from, to]) {
      const value = select.value;
      select.replaceChildren(...available.map(c => new Option(c.id, c.id)));
      if (available.some(c => c.id === value)) select.value = value;
      else if (select === to) select.selectedIndex = available.length - 1;
    }
  }

  function outputFormat() {
    return ['exit', 'stdout'].includes(compare.value) ? 'run' : compare.value;
  }

  function refresh() {
    range = available.slice(from.selectedIndex, to.selectedIndex + 1);
    const binary = mode.value === 'binary';
    help.textContent = binary ?
      'Binary search assumes a monotone change. It can miss a regression that later disappears.' :
      'Linear scan compares every version with the first.';
    help.append(' The first Nim pane supplies the flags.');
    if (compare.value === 'check') help.append(' Check stops after semantic analysis.');
    if (compare.value === 'wasm') help.append(' Compilation builds and links WASM without running it.');
    if (available.length < versions.length) help.append(' Only versions with Check are listed.');
    start.disabled = range.length < 2;
    size.textContent = available.length < 2 ? 'At least two Nim versions are required.' :
      start.disabled ? 'Choose an earlier start version.' :
      estimate(range, outputFormat(), binary);
  }

  function running(active) {
    for (const select of controls) select.disabled = active;
    start.textContent = active ? 'Stop' : 'Start scan';
    start.classList.toggle('running', active);
  }

  function finish(message) {
    const scan = current;
    current = null;
    running(false);
    refresh();
    scan.summary = status.textContent = `${message} ${body.rows.length} of ${scan.range.length} checked.`;
    issue.disabled = !body.rows.length;
    issue.onclick = async () => {
      const link = await scan.link;
      if (!link) {
        const message = scan.linkError || 'Could not create a NimPlay link for this project.';
        status.textContent = scan.summary + ' ' + message;
        return notice(message);
      }
      copy(markdown(scan, link), 'GitHub issue copied');
    };
  }

  function stop() {
    if (!current) return;
    current.job?.request?.abort();
    finish('Stopped.');
  }

  function clear() {
    issue.disabled = table.hidden = true;
    issue.onclick = null;
    status.textContent = '';
    body.replaceChildren();
  }

  function record(rows, i, result) {
    const { value, detail } = outcome(result, compare.value);
    const changed = i > 0 && value !== rows[0].value;
    const label = i === 0 ? 'Baseline' : changed ? 'Changed' : 'Same';
    const text = detail ? value + ' · ' + detail : value;
    rows[i] = { id: range[i].id, value, changed, label, text };
    const row = body.insertRow(rows.slice(0, i).filter(Boolean).length);
    row.classList.toggle('changed', changed);
    row.insertCell().textContent = range[i].id;
    row.insertCell().textContent = label;
    const cell = row.insertCell();
    if (text.length > 300) {
      const details = document.createElement('details');
      const preview = document.createElement('summary');
      preview.textContent = text.slice(0, 120) + '…';
      details.append(preview, text);
      cell.append(details);
    } else cell.textContent = text;
    table.hidden = false;
    return changed;
  }

  async function search() {
    clear();
    running(true);
    const binary = mode.value === 'binary', format = outputFormat();
    const rows = [], comparison = compare.selectedOptions[0].textContent;
    const scan = current = { range, binary, comparison, rows };
    let compiler;
    try {
      const { source, modules, flags, packages, cases } = scan.input = snapshot();
      const ids = range.length <= 6 ? range.map(c => c.id) : [from.value, to.value];
      scan.link = issueLink(ids, format).catch(error => { scan.linkError = error.message; });
      const probes = binary ? bisect(range.length) : range.keys();
      let step = probes.next();
      while (!step.done) {
        const i = step.value;
        compiler = range[i];
        status.textContent = `Checking Nim ${compiler.id}… · ${body.rows.length} checked`;
        const job = scan.job = compiler.fork();
        const result = await job.start(source, format, flags, { modules, packages, cases });
        if (scan !== current) return;
        if (job.error || !result) throw Error(job.error || 'No compiler result.');
        step = probes.next(record(rows, i, result));
      }
      const first = rows.findIndex(row => row?.changed);
      finish(first > 0 ? `First change in Nim ${range[first].id} after ${range[first - 1].id}.` :
        binary && range.length > 2 ? 'Endpoints match. Intermediate versions were skipped.' : 'No change found.');
    } catch (error) {
      if (scan === current) finish(`Incomplete${compiler ? ' at Nim ' + compiler.id : ''}. ${error.message}`);
    }
  }

  if (checks.length < 2) {
    compare.options[0].disabled = true;
    compare.value = 'wasm';
  }
  options();
  dialog.onchange = event => {
    clear();
    if (event.target === compare) options();
    refresh();
  };
  button.disabled = false;
  button.onclick = () => { clear(); refresh(); dialog.showModal(); };
  start.onclick = () => current ? stop() : search();
  close.onclick = () => { stop(); dialog.close(); };
  dialog.oncancel = stop;
  dialog.onclose = () => { if (!dialog.open) stop(); };
  return () => { close.onclick(); clear(); };
}
