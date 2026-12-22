import { catalog, mb } from './compilers.js';
import { editor, showProblem, clearProblem, readLink, share, copy } from './editor.js';

const $ = selector => document.querySelector(selector);
const panes = [];
const downloads = new Map();
const run = $('#run');
const dialog = $('dialog');
const diff = $('#diff');
const limit = 6;
let compilers = [], revision = 0, batch, frame;

function view(name) {
  document.body.dataset.view = name;
  for (const button of document.querySelectorAll('nav button')) {
    button.setAttribute('aria-pressed', button.dataset.view === name);
  }
  if (name === 'editor') editor.refresh();
}
for (const button of document.querySelectorAll('nav button')) button.onclick = () => view(button.dataset.view);
view('editor');

const divider = $('#divider');
function split(percent) {
  const width = Math.min(70, Math.max(30, percent));
  $('main').style.setProperty('--split', width + '%');
  divider.setAttribute('aria-valuenow', width.toFixed());
}
divider.onpointerdown = e => divider.setPointerCapture(e.pointerId);
divider.onpointermove = e => {
  if (divider.hasPointerCapture(e.pointerId)) split(e.clientX * 100 / innerWidth);
};
divider.ondblclick = () => split(55);
divider.onkeydown = e => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') split(+divider.ariaValueNow + (e.key === 'ArrowLeft' ? -2 : 2));
};

$('#share').onclick = () => share(panes.map(p => p.compiler.id));
$('#manage').onclick = () => dialog.showModal();
$('#dismiss').onclick = () => dialog.close();

function isQueued(compiler) {
  return panes.some(pane => pane.compiler === compiler && pane.queued);
}

function installRow(compiler) {
  const row = $('#download-row').content.firstElementChild.cloneNode(true);
  row.querySelector('strong').textContent = compiler.name;
  row.querySelector('button').onclick = () => {
    if (isQueued(compiler)) return; // Also guard the frame before update() paints.
    if (compiler.stage) compiler.request.abort();
    else if (compiler.installed) compiler.remove();
    else compiler.start();
  };
  downloads.set(compiler, row);
  $('#inventory').append(row);
}

function progress(el, compiler) {
  el.hidden = compiler.stage !== 'Downloading';
  el.max = compiler.size;
  el.value = compiler.bytes || 0;
}

function nextCompiler() {
  const available = compilers.filter(c => !panes.some(p => p.compiler === c));
  const branch = c => c.id.slice(0, c.id.lastIndexOf('.'));
  return available.find(c => c.engine === 'Nimony') || available.find(c => c.installed) ||
    available.find(c => panes.every(p => branch(p.compiler) !== branch(c))) || available[0];
}

function update() {
  // Network chunks may arrive hundreds of times per second.
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    const running = batch || panes.some(p => p.compiler.stage);
    const missing = panes.reduce((n, p) => n + (p.compiler.installed ? 0 : p.compiler.size), 0);
    run.disabled = !panes.length;
    run.title = `${running ? 'Stop' : 'Run'} (Ctrl / Cmd + Enter)`;
    run.querySelector('use').setAttribute('href', running ? '#stop' : '#play');
    run.querySelector('span').textContent = running ? 'Stop' : missing ? `Download & run · ${mb(missing)}` :
      panes.length > 1 ? 'Run all' : 'Run';
    $('#compare').disabled = !!batch || panes.length >= limit || !nextCompiler();
    diff.hidden = panes.length < 2;
    const first = panes[0]?.result;
    diff.disabled = !first || !panes.slice(1).some(p => p.result?.revision === first.revision);
    for (const { compiler: c, el, result, queued } of panes) {
      const state = el.querySelector('.state');
      const error = el.querySelector('.load-error');
      if (error.textContent !== c.error) error.textContent = c.error;
      const stale = result && revision !== result.revision;
      state.textContent = queued ? 'Queued' : c.stage ? c.status : c.error ? 'Failed' :
        !c.installed ? `Not downloaded · ${mb(c.size)}` : stale ? 'Outdated' :
        result ? `Exit ${result.code}` : c.status;
      state.classList.toggle('failed', !!(c.error || result?.code));
      state.title = c.status;
      progress(el.querySelector('progress'), c);
      el.querySelector('.single use').setAttribute('href', c.stage ? '#stop' : '#play');
      const single = el.querySelector('.single');
      single.title = c.stage ? 'Stop' : c.installed ? 'Run' : `Download & run · ${mb(c.size)}`;
      single.setAttribute('aria-label', `${single.title} (${c.name})`);
      single.disabled = !!queued || !!(batch && !c.stage);
      el.querySelector('.copy').disabled = !result;
      const close = el.querySelector('.close');
      close.hidden = panes.length === 1;
      close.disabled = !!batch;
      el.querySelector('select').disabled = !!(c.stage || batch);
    }
    let total = 0;
    for (const [c, row] of downloads) {
      if (c.installed) total += c.size;
      row.querySelector('span').textContent = c.error || (c.stage ? c.status : `${c.status} · ${mb(c.size)}`);
      const button = row.querySelector('button');
      button.disabled = isQueued(c);
      button.textContent = button.disabled ? 'Queued' : c.stage ? 'Cancel' :
        c.installed ? 'Remove' : c.error ? 'Retry' : 'Download';
      progress(row.querySelector('progress'), c);
    }
    $('footer').textContent = `${mb(total)} downloaded`;
  });
}

function refreshChoices() {
  // Keep the active versions together at the top of a long download list.
  const inventory = $('#inventory');
  const active = panes.map(pane => pane.compiler);
  for (const item of new Set([...active, ...compilers])) inventory.append(downloads.get(item));
  for (const { el, compiler } of panes) {
    const select = el.querySelector('select');
    select.replaceChildren();
    let group;
    for (const c of compilers) {
      const label = c.name.slice(0, c.name.lastIndexOf('.'));
      if (group?.label !== label) {
        group = document.createElement('optgroup');
        group.label = label;
        select.append(group);
      }
      const option = new Option(c.name, c.id, false, c === compiler);
      option.disabled = c !== compiler && panes.some(p => p.compiler === c);
      group.append(option);
    }
  }
  renderOutput();
  update();
}

function addPane(compiler) {
  if (!compiler || panes.length >= limit) return;
  const el = $('#pane').content.firstElementChild.cloneNode(true);
  const pane = { compiler, el };
  panes.push(pane);
  $('#panes').append(el);
  el.querySelector('select').onchange = e => {
    pane.compiler = compilers.find(c => c.id === e.target.value);
    pane.result = null;
    clearProblem();
    refreshChoices();
  };
  el.querySelector('.close').onclick = () => {
    pane.compiler.request?.abort();
    panes.splice(panes.indexOf(pane), 1);
    el.remove();
    clearProblem();
    refreshChoices();
  };
  el.querySelector('.single').onclick = () => {
    if (pane.queued) return;
    if (pane.compiler.stage) pane.compiler.request.abort();
    else execute(pane, editor.getValue(), revision);
  };
  el.querySelector('.copy').onclick = () => {
    // Don't copy Diff annotations into the program's output.
    if (!pane.result) return;
    const { diagnostics, stderr, output } = pane.result;
    const separator = stderr && output && !stderr.endsWith('\n') ? '\n' : '';
    copy([...diagnostics.map(formatIssue), stderr + separator + output].join('\n'), 'Output copied');
  };
  refreshChoices();
}
$('#compare').onclick = () => {
  addPane(nextCompiler());
  $('#panes').lastChild.scrollIntoView({ block: 'nearest' });
};

diff.onclick = () => {
  diff.setAttribute('aria-pressed', diff.getAttribute('aria-pressed') !== 'true');
  renderOutput();
};

function formatIssue(issue) {
  return `${issue.file.split('/').pop()}:${issue.line}:${issue.column} ${issue.level}: ${issue.message}`;
}

function renderDiff(output, reference, text) {
  // Bound DOM work by line count, not string length. Keep line endings so a
  // final newline isn't counted as an extra blank line.
  const maxLines = 4096;
  const split = value => value ? value.split(/(?<=\n)/, maxLines + 1) : [];
  const base = split(reference), lines = split(text);
  const count = Math.max(base.length, lines.length);
  if (count > maxLines) {
    const note = document.createElement('div');
    note.className = 'diff-note';
    note.textContent = `Diff unavailable: more than ${maxLines} lines.`;
    output.append(note, text);
    return;
  }
  for (let i = 0; i < count; i++) {
    const line = lines[i];
    if (line === base[i]) {
      output.append(line);
      continue;
    }
    const mark = document.createElement('mark');
    mark.textContent = line === undefined ? 'Missing line' : line === '\n' ? 'Empty line' : line.replace(/\n$/, '');
    output.append(mark);
    if (i < count - 1 || line?.endsWith('\n')) output.append('\n');
  }
}

function renderOutput() {
  const compare = diff.getAttribute('aria-pressed') === 'true';
  const first = panes[0]?.result;
  for (const { el, compiler, result } of panes) {
    const output = el.querySelector('.result');
    output.replaceChildren();
    if (!result) continue;
    for (const issue of result.diagnostics) {
      const link = document.createElement('button');
      link.className = 'issue';
      link.textContent = formatIssue(issue);
      link.onclick = () => {
        if (result.revision !== revision) return;
        view('editor');
        showProblem(compiler.name, issue, true);
      };
      output.append(link);
    }
    if (result.stderr) {
      const log = document.createElement('div');
      log.className = 'stderr';
      log.textContent = result.stderr;
      output.append(log);
    }
    if (compare && first && first.revision === result.revision && first.output !== result.output) {
      renderDiff(output, first.output, result.output);
    } else output.append(result.output);
  }
}

editor.on('change', () => { revision++; update(); });
async function execute(pane, source, rev) {
  pane.queued = false;
  pane.result = null;
  clearProblem();
  const task = pane.compiler.start(source);
  renderOutput();
  const result = await task;
  if (result) {
    pane.result = { ...result, revision: rev };
    // A faster worker must not determine which compiler's fix is shown.
    if (!batch && rev === revision) highlightError([pane]);
  }
  renderOutput();
  update();
}

function highlightError(list) {
  for (const { compiler, result } of list) {
    const error = result?.diagnostics.find(d => d.level === 'Error');
    if (error) return showProblem(compiler.name, error);
  }
}

function stop() {
  batch?.abort();
  for (const pane of panes) pane.compiler.request?.abort();
}

run.onclick = async () => {
  if (batch || panes.some(p => p.compiler.stage)) return stop();
  view('results');
  batch = new AbortController();
  const source = editor.getValue(), rev = revision;
  const queue = [...panes];
  for (const pane of queue) pane.queued = true;
  // Limit peak memory on phones. Every pane gets the same source revision.
  async function drain() {
    while (queue.length && !batch.signal.aborted) await execute(queue.shift(), source, rev);
  }
  try { await Promise.all([drain(), drain()]); }
  finally {
    if (!batch.signal.aborted && rev === revision) highlightError(panes);
    batch = null;
    for (const pane of panes) pane.queued = false;
    update();
  }
};
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !dialog.open && !e.repeat) {
    e.preventDefault();
    run.click();
  }
});

let currentUrl, position = 0, selected = [];
function loadPanes() {
  for (const id of new Set(selected)) addPane(compilers.find(c => c.id === id));
  if (!panes.length) {
    addPane(compilers[0]);
    addPane(compilers.find(c => c.engine !== compilers[0].engine));
  }
}

function navigate() {
  // A cancelled Back/Forward returns to the current entry. Do not reload it
  // (or ask again) and, in particular, do not overwrite the destination URL.
  if (location.href === currentUrl) return;
  const next = history.state?.nimplayPosition ?? (currentUrl ? position + 1 : 0);
  const link = readLink();
  if (!link || (!editor.isClean() && editor.getValue() !== link.source &&
      !confirm('Discard unsaved changes and open the shared code?'))) {
    if (currentUrl && position !== next) {
      history.go(position - next);
    } else {
      // A malformed initial URL has no previous playground entry.
      currentUrl ??= location.href.split('#')[0];
      history.replaceState({ ...history.state, nimplayPosition: position }, '', currentUrl);
    }
    return;
  }
  currentUrl = location.href;
  position = next;
  history.replaceState({ ...history.state, nimplayPosition: position }, '');
  stop();
  panes.length = 0;
  $('#panes').replaceChildren();
  editor.setValue(link.source);
  editor.clearHistory();
  editor.markClean();
  selected = link.selected;
  if (compilers.length) loadPanes();
  view('editor');
}
window.addEventListener('hashchange', navigate);
navigate();

try {
  compilers = await catalog(update);
  for (const c of compilers) installRow(c);
  loadPanes();
} catch (error) {
  $('#panes').textContent = $('#inventory').textContent = error.message;
  view('results');
}
