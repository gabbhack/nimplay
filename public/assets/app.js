import { catalog, mb, sizeOf, downloadSize, cacheChanges, refreshCache } from './compilers.js?v=13';
import { examples, initExamples, clearLesson } from './examples.js?v=14';
import { normalizeFlags } from './flags.js';
import { initInput, renderRuntime } from './runtime.js?v=2';
import { initRuntime, devices } from './linux.js?v=6';
import { formatDocument } from './format.js';
import { highlight } from './highlight.js';
import { initDiff, clearHighlights, renderDiff } from './diff.js';
import { initRegression } from './regression.js?v=7';
import { initNavigation } from './navigation.js?v=7';
import { initCommands, embedded } from './commands.js';
import { initOffline } from './offline.js';
import { initProjects } from './projects.js?v=2';
import { readLink, validateState, shareURL } from './share.js?v=5';
import { initPackages, selectPackages, packageNames, packageSnapshot, packageLocks } from './package-manager.js?v=11';
import { editor, project, notice, sourceLocation, runtimeLocation, showProblem, clearProblem, copy } from './editor.js?v=16';

const $ = selector => document.querySelector(selector);
const panes = [];
const downloads = new Map();
const run = $('#run');
const dialog = $('#compilers');
const diff = $('#diff');
const formatNames = { run: 'Run', c: 'C', cpp: 'C++', llvm: 'LLVM IR', nif: 'NIF', js: 'JS',
  wasm: 'WASM', wat: 'WAT', check: 'Check', macro: 'Expand Macro', arc: 'Expand ARC', ast: 'AST', typed: 'Typed AST' };
const limit = 6;
const input = initInput(() => { clearProblem(); revised(); });
let cleanInputs = '[]';
let compilers = [], revision = 0, batch, frame, projects, applying, closeRegression;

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

const flagDialog = $('#flag-settings');
const flagInput = $('#compiler-flags');
let flags = '', cleanFlags = '', editing, paneEdits = false;
function effective(pane, global = flags) {
  return [pane.inherit && global, pane.flags].filter(Boolean).join(' ');
}
function layout() {
  return panes.map(({ compiler, format, flags, inherit, target, linux }) => ({
    id: compiler.id, format, flags, inherit, target, linux, revision: compiler.revision,
  }));
}
function setFlags(text) {
  flags = text;
  $('#flags').classList.toggle('active', !!flags);
  $('#flags').title = flags || 'Compiler flags';
}
function editFlags(pane) {
  editing = pane;
  $('#flag-title').textContent = pane ? pane.compiler.name + ' · Pane flags' : 'Compiler flags';
  $('label[for=compiler-flags]').textContent = pane ? 'Options for this pane' : 'Apply to all inheriting panes';
  $('#inherit-label').hidden = !pane;
  $('#inherit').checked = pane?.inherit ?? true;
  flagInput.value = pane ? pane.flags : flags;
  $('#flag-error').textContent = '';
  flagDialog.showModal();
}
$('#flags').onclick = () => editFlags();
$('#cancel-flags').onclick = () => flagDialog.close();
flagInput.oninput = () => { $('#flag-error').textContent = ''; };
for (const preset of document.querySelectorAll('#presets button')) {
  preset.onclick = () => {
    flagInput.value = preset.dataset.flags;
    $('#flag-error').textContent = '';
    flagInput.focus();
  };
}
flagDialog.querySelector('form').onsubmit = event => {
  event.preventDefault();
  let text;
  const inherit = $('#inherit').checked;
  try {
    text = normalizeFlags(flagInput.value);
    if (editing) normalizeFlags(effective({ flags: text, inherit }));
    else {
      for (const pane of savedLayout || panes) normalizeFlags(effective(pane, text));
    }
  } catch (error) {
    $('#flag-error').textContent = error.message;
    flagInput.focus();
    return;
  }
  if (editing) {
    if (editing.flags !== text || editing.inherit !== inherit) {
      paneEdits = true;
      projects?.changed();
      editing.flags = text;
      editing.inherit = inherit;
      savedLayout = null;
      clearProblem();
      update();
    }
  } else if (text !== flags) {
    setFlags(text);
    projects?.changed();
    clearProblem();
    update();
  }
  flagDialog.close();
};

function getState() {
  return { ...project.snapshot(), selected: panes.length ? layout() : selected, flags,
    packages: packageNames(), locks: packageLocks(), inputs: input.snapshot() };
}

$('#share').onclick = async () => {
  try { await copy(await shareURL(getState()), 'Link copied'); }
  catch (error) { notice(error.message); }
};
function refreshDownloads(event) {
  // Keep the last known inventory if storage becomes unavailable.
  refreshCache(compilers, event?.data).then(update).catch(() => {});
}
$('#manage').onclick = () => {
  renderDownloads();
  refreshDownloads();
  dialog.showModal();
};
if (cacheChanges) cacheChanges.onmessage = refreshDownloads;
$('#dismiss').onclick = () => dialog.close();

function uses(pane, item) {
  if (!pane.compiler.installation) return false;
  if (pane.compiler.installation === item) return true;
  if (item.engine !== 'Linux' || !pane.linux || pane.format !== 'run') return false;
  return pane.compiler.layersFor(pane.linux).includes(item);
}

function installRow(compiler) {
  const row = $('#download-row').content.firstElementChild.cloneNode(true);
  row.querySelector('strong').textContent = compiler.label;
  if (compiler.revision) row.title = compiler.revision;
  row.querySelector('button').onclick = () => {
    const active = panes.find(p => p.compiler.stage && uses(p, compiler));
    if (active) return;
    if (compiler.stage) compiler.request.abort();
    else if (compiler.installed) compiler.remove();
    else compiler.install(panes.map(p => p.compiler));
  };
  const remove = document.createElement('button');
  remove.onclick = () => { if (!compiler.stage) compiler.remove(); };
  downloads.set(compiler, { row, remove });
  $('#inventory').append(row);
}

function progress(el, compiler) {
  el.hidden = compiler.stage !== 'Downloading';
  el.max = compiler.transferSize || compiler.size;
  el.value = compiler.bytes || 0;
}

// Adapt inherited settings when choosing a different compiler. Explicit
// settings from a project or link must not silently switch targets.
function inheritedLinux(compiler, linux) {
  if (!linux || !compiler.supportsLinux) return;
  return compiler.threads ? linux : { ...linux, mode: 'single' };
}

function nextCompiler() {
  const format = panes[0]?.format;
  const unused = compilers.filter(c => !panes.some(p => p.compiler.installation === c));
  if (panes[0]?.linux && format === 'run') {
    const threads = panes[0].linux.mode !== 'single';
    return unused.find(c => c.supportsLinux && (!threads || c.threads)) || panes[0].compiler.installation;
  }
  const matching = unused.filter(c => c.formats.includes(format));
  const available = matching.length ? matching : unused;
  const branch = c => c.revision ? c.id : c.id.slice(0, c.id.lastIndexOf('.'));
  return available.find(c => c.engine === 'Nimony' && !c.revision) || available.find(c => c.complete) ||
    available.find(c => panes.every(p => branch(p.compiler) !== branch(c))) || available[0] || compilers[0];
}

function current(pane, result) {
  return result && result.revision === revision && result.flags === effective(pane);
}

function comparable(first, result) {
  return result && !first.truncated && !result.truncated && result.revision === first.revision &&
    result.format === first.format && first.escaped === result.escaped &&
    (first.format === 'run' || (!first.code && !result.code));
}

function update() {
  // Network chunks may arrive hundreds of times per second.
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    const running = batch || panes.some(p => p.compiler.stage);
    const blocked = panes.some(p => p.unavailable);
    const missing = blocked ? 0 : downloadSize(panes);
    const generating = panes.filter(p => p.format !== 'run').length;
    const mixed = generating > 0 && generating < panes.length;
    const action = panes.every(p => p.format === 'check') ? 'Check' : mixed ? 'Run & generate' : generating ? 'Generate' : 'Run';
    run.disabled = !panes.length || (!running && blocked);
    $('#examples').disabled = !!running;
    run.title = blocked && !running ? 'Choose available compilers and output formats first' :
      `${running ? 'Stop' : action} (Ctrl / Cmd + Enter)`;
    run.querySelector('use').setAttribute('href', running ? '#stop' : '#play');
    run.querySelector('span').textContent = running ? 'Stop' : blocked ? 'Check panes' :
      missing ? `Download & ${mixed ? 'start' : action.toLowerCase()} · ${mb(missing)}` :
      panes.length > 1 && !mixed ? action + ' all' : action;
    $('#compare').disabled = !!batch || panes.length >= limit || !nextCompiler();
    diff.hidden = panes.length < 2;
    const first = panes[0]?.result;
    diff.disabled = !first || !panes.slice(1).some(p => comparable(first, p.result));
    const reference = diff.getAttribute('aria-pressed') === 'true' ? first : null;
    for (const pane of panes) {
      const { compiler: c, el, result } = pane;
      renderOutput(pane, reference);
      const state = el.querySelector('.state');
      const error = el.querySelector('.load-error');
      const problem = pane.unavailable || c.error;
      if (error.textContent !== problem) error.textContent = problem;
      const stale = result && !current(pane, result);
      if (result) for (const link of el.querySelectorAll('button.issue')) link.disabled = stale;
      const missing = pane.unavailable ? 0 : downloadSize([pane]);
      const local = el.querySelector('.pane-flags');
      local.disabled = !!c.stage;
      for (const input of el.querySelectorAll('.linux-options input')) input.disabled = !!(c.stage || batch);
      el.querySelector('.target').disabled = !!(c.stage || batch);
      local.classList.toggle('active', !!pane.flags || !pane.inherit);
      local.title = 'Pane flags · ' + (effective(pane) || 'Default');
      local.textContent = pane.flags || (pane.inherit ? 'Flags' : 'Default');
      local.setAttribute('aria-label', local.title);
      el.querySelector('.duplicate').disabled = !c.installation || !!batch || panes.length >= limit;
      state.textContent = pane.unavailable ? 'Unavailable' : c.stage ? c.status : c.error ? 'Failed' :
        missing ? (c.partial ? `Partial · ${mb(missing)} remaining` : `Not downloaded · ${mb(missing)}`) : stale ? 'Outdated' :
        result ? `Exit ${result.code}` : c.complete ? c.status : 'Ready';
      state.classList.toggle('failed', !!(problem || result?.code));
      state.title = pane.unavailable || (pane.format === 'run' && pane.linux ? 'Linux ARM64 · TinyCC' : c.status);
      if (c.installation) progress(el.querySelector('progress'), c);
      el.querySelector('.single use').setAttribute('href', c.stage ? '#stop' : '#play');
      const single = el.querySelector('.single');
      const verb = pane.format === 'check' ? 'Check' : pane.format === 'run' ? 'Run' : `Generate ${formatNames[pane.format]}`;
      single.title = pane.unavailable || (c.stage ? 'Stop' : !missing ? verb :
        `Download & ${verb[0].toLowerCase() + verb.slice(1)} · ${mb(missing)}`);
      single.setAttribute('aria-label', `${single.title} (${c.name})`);
      single.disabled = !!(pane.unavailable || (batch && !c.stage));
      el.querySelector('.copy').disabled = !result || result.escaped || (result.format !== 'run' && !!result.code);
      const close = el.querySelector('.close');
      close.hidden = panes.length === 1;
      close.disabled = !!batch;
      for (const select of el.querySelectorAll('select')) select.disabled = !!(c.stage || batch);
    }
    if (dialog.open) renderDownloads();
  });
}

function renderDownloads() {
  const total = sizeOf(compilers[0]?.store.inventory || []);
  for (const [c, { row, remove }] of downloads) {
    const jobs = panes.filter(p => uses(p, c)).map(p => p.compiler);
    const active = jobs.find(job => job.stage);
    const problem = !c.stage && !c.installed && [c, ...jobs].find(job => c.canRetry(job))?.error;
    const resumable = !active && c.partial && !c.installed;
    const removeLabel = c.removalError ? 'Retry removal' : 'Remove';
    if (!c.stage && resumable) {
      remove.textContent = removeLabel;
      if (!remove.parentNode) row.append(remove);
    } else remove.remove();
    row.querySelector('span').textContent = active?.status || c.removalError || problem ||
      (c.stage || resumable ? c.status : `${c.status} · ${mb(c.size)}`);
    const button = row.querySelector('button');
    button.disabled = !!active;
    button.textContent = active ? (active.stage === 'Queued' ? 'Queued' : 'In use') : c.stage ? 'Cancel' :
      c.installed ? removeLabel : problem ? 'Retry' : c.complete ? 'Verify' : 'Download';
    progress(row.querySelector('progress'), active || c);
  }
  $('#compilers footer span').textContent = `${mb(total)} cached · Sizes before HTTP compression`;
}

function refreshChoices() {
  // Keep the active versions together at the top of a long download list.
  const inventory = $('#inventory');
  const active = panes.map(pane => pane.compiler.installation).filter(Boolean);
  const choices = [...compilers].sort((a, b) => Number(!!b.revision) - Number(!!a.revision));
  for (const item of new Set([...active, ...choices, ...downloads.keys()])) inventory.append(downloads.get(item).row);
  for (const { el, compiler } of panes) {
    const select = el.querySelector('.compiler');
    select.replaceChildren();
    let group;
    select.title = compiler.label;
    if (!compiler.installation) select.append(unavailableOption(compiler.id));
    for (const c of choices) {
      const label = c.revision ? 'Development' : c.name.slice(0, c.name.lastIndexOf('.'));
      if (group?.label !== label) {
        group = document.createElement('optgroup');
        group.label = label;
        select.append(group);
      }
      const option = new Option(c.name, c.id, false, c === compiler.installation);
      if (c.revision) option.title = c.label;
      group.append(option);
    }
  }
  update();
}

function unavailableOption(value) {
  const option = new Option(`${value} (unavailable)`, value, false, true);
  option.disabled = true;
  return option;
}

function addPane(compiler, format = 'run', { id, flags = '', inherit = true, target = '', linux, revision: saved } = {}) {
  if ((!compiler && !id) || panes.length >= limit) return;
  const el = $('#pane').content.firstElementChild.cloneNode(true);
  const pane = { compiler: compiler?.fork() ?? { id, name: id, label: id, revision: saved },
    el, format, flags, inherit, target, linux };
  panes.push(pane);
  $('#panes').append(el);
  const picker = el.querySelector('.format');
  const name = el.querySelector('.target');
  const build = el.querySelector('.build');
  function showBuild(saved) {
    const { revision, label } = pane.compiler;
    build.hidden = !revision || !pane.compiler.installation;
    if (build.hidden) return;
    build.textContent = label;
    build.href = `https://github.com/nim-lang/${pane.compiler.engine}/commit/${revision}`;
    build.title = revision;
    if (saved && saved !== revision) build.append(` · Saved with ${saved.slice(0, 7)}`);
  }
  showBuild(saved);
  function showTarget() {
    const macro = pane.format === 'macro';
    name.parentElement.hidden = !macro && pane.format !== 'arc';
    name.previousElementSibling.textContent = macro ? 'Macro' : 'Procedure';
    name.placeholder = macro ? 'e.g. twice' : 'e.g. demo';
    name.value = pane.target;
    name.setCustomValidity('');
  }
  name.oninput = () => {
    projects?.changed();
    savedLayout = null;
    paneEdits = true;
    pane.target = name.value.trim();
    name.setCustomValidity('');
    pane.result = null;
    pane.compiler.failure = null;
    clearProblem();
    update();
  };
  const refreshRuntime = initRuntime(pane, () => {
    projects?.changed();
    savedLayout = null;
    paneEdits = true;
    pane.result = null;
    pane.compiler.failure = null;
    clearProblem();
    update();
  });
  function refreshFormats(switching = false) {
    const { compiler } = pane;
    const choices = compiler.installation ? ['run', ...compiler.formats] : [];
    // Only adapt a previously valid format on an explicit compiler switch.
    if (switching && !pane.unavailable && !choices.includes(pane.format)) pane.format = 'run';
    pane.unavailable = !compiler.installation ? `${compiler.id} is unavailable. Choose another compiler.` :
      !choices.includes(pane.format) ? `${compiler.name} cannot generate ${pane.format}. Choose another format or compiler.` : '';
    showTarget();
    refreshRuntime();
    picker.replaceChildren(...choices.map(f => new Option(formatNames[f], f, false, f === pane.format)));
    if (pane.unavailable) picker.prepend(unavailableOption(pane.format));
  }
  refreshFormats();
  picker.onchange = () => {
    projects?.changed();
    savedLayout = null;
    pane.format = picker.value;
    pane.compiler.failure = null;
    refreshFormats();
    pane.result = null;
    clearProblem();
    update();
  };
  el.querySelector('.compiler').onchange = e => {
    projects?.changed();
    savedLayout = null;
    pane.compiler = compilers.find(c => c.id === e.target.value).fork();
    pane.linux = inheritedLinux(pane.compiler, pane.linux);
    showBuild();
    refreshFormats(true);
    pane.result = null;
    clearProblem();
    refreshChoices();
  };
  el.querySelector('.pane-flags').onclick = () => editFlags(pane);
  el.querySelector('.duplicate').onclick = () => {
    projects?.changed();
    savedLayout = null;
    addPane(pane.compiler, pane.format, pane);
    $('#panes').lastChild.scrollIntoView({ block: 'nearest' });
  };
  el.querySelector('.close').onclick = () => {
    projects?.changed();
    savedLayout = null;
    pane.compiler.request?.abort();
    clearHighlights(pane);
    panes.splice(panes.indexOf(pane), 1);
    el.remove();
    clearProblem();
    refreshChoices();
  };
  el.querySelector('.single').onclick = () => {
    if (pane.compiler.stage) pane.compiler.request.abort();
    else execute(pane, snapshot(), revision);
  };
  el.querySelector('.copy').onclick = () => {
    // Don't copy Diff annotations into the program's output.
    if (!pane.result) return;
    const { diagnostics, stderr, output, format, code } = pane.result;
    if (format !== 'run' && !code) return copy(output, `${formatNames[format]} copied`);
    const separator = stderr && output && !stderr.endsWith('\n') ? '\n' : '';
    copy([...diagnostics.map(formatIssue), stderr + separator + output].join('\n'), 'Output copied');
  };
  refreshChoices();
}
$('#compare').onclick = () => {
  projects?.changed();
  savedLayout = null;
  const first = panes[0], compiler = nextCompiler();
  addPane(compiler, first.format, { ...first, linux: inheritedLinux(compiler, first.linux) });
  $('#panes').lastChild.scrollIntoView({ block: 'nearest' });
};

initDiff(panes, update);
diff.onclick = () => {
  diff.setAttribute('aria-pressed', diff.getAttribute('aria-pressed') !== 'true');
  update();
};

function formatIssue(issue) {
  const file = issue.file.startsWith('/packages/') ? issue.file.slice(1) :
    issue.file.startsWith('/tmp/') ? issue.file.slice(5) : issue.file.split('/').pop();
  return `${file}:${issue.line}:${issue.column} ${issue.level}: ${issue.message}`;
}

function nifDownload(result) {
  const row = document.createElement('div');
  row.className = 'nif-file';
  const save = document.createElement('button');
  save.textContent = 'Download NIF';
  save.onclick = () => {
    const link = document.createElement('a');
    link.download = 'main.nif';
    link.href = URL.createObjectURL(result.nif);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  row.append(save);
  if (result.escaped) row.append('Not UTF-8. Showing escaped bytes; offsets refer to the original file.');
  return row;
}

function renderOutput(pane, first) {
  const { el, result } = pane;
  const reference = first && first !== result && comparable(first, result) ? first.output : null;
  // Runs publish immutable results. Progress, editor changes and other panes'
  // completions should not rebuild this output or disturb its scroll position.
  if (pane.drawn === result && pane.reference === reference) return;
  clearHighlights(pane);
  pane.reference = reference;
  if (pane.drawn !== result) {
    pane.drawn = result;
    renderRuntime(el, result);
    const output = el.querySelector('.result');
    if (!result) {
      pane.stdout = null;
      return output.replaceChildren();
    }
    pane.stdout = document.createElement(result.format === 'run' || result.code ? 'div' : 'code');
    output.replaceChildren(renderMessages(pane, result), pane.stdout);
  }
  if (!result) return;
  renderDiff(pane, reference);
  if (pane.stdout.tagName === 'CODE') {
    pane.highlight = highlight(pane.stdout, result.format, el.querySelector('.output'));
  }
}

function renderMessages(pane, result) {
  const content = document.createDocumentFragment();
  function sourceLink(issue, text) {
    const active = issue.location && current(pane, result);
    const link = document.createElement(active ? 'button' : 'div');
    link.className = 'issue';
    link.textContent = text;
    if (active) link.onclick = () => {
      if (!current(pane, result)) return;
      view('editor');
      showProblem(pane.compiler.name, issue, true);
    };
    return link;
  }
  for (const issue of result.diagnostics) content.append(sourceLink(issue, formatIssue(issue)));
  if (result.stderr) {
    const log = document.createElement('div');
    log.className = 'stderr';
    const trace = result.runtime;
    if (trace) {
      log.append(result.stderr.slice(0, trace.index), sourceLink(trace, trace.text),
        result.stderr.slice(trace.index + trace.text.length));
    } else log.textContent = result.stderr;
    content.append(log);
  }
  if (result.nif) content.append(nifDownload(result));
  else if (result.escaped) content.append('Non-UTF-8 stdout. Showing escaped bytes.');
  return content;
}

function revised() {
  if (!applying) projects?.changed();
  revision++;
  update();
}
editor.on('change', revised);
editor.on('filesChanged', revised);

// Snapshot once before entering the run queue, not when each slot opens.
function snapshot() {
  return { ...project.snapshot(), flags, packages: packageSnapshot(), cases: input.snapshot() };
}

function regressionFlags() {
  const pane = panes.find(p => p.compiler.engine === 'Nim');
  return pane ? effective(pane) : flags;
}

async function execute(pane, { source, flags, modules, packages, cases }, rev) {
  if (pane.unavailable) return;
  pane.result = null;
  clearProblem();
  const { compiler, format } = pane;
  if ((format === 'macro' || format === 'arc') && !/^[a-z]\w{0,127}$/i.test(pane.target)) {
    const field = pane.el.querySelector('.target');
    field.setCustomValidity('Enter a macro or procedure name.');
    field.reportValidity();
    update();
    return;
  }
  const options = effective(pane, flags);
  const linux = format === 'run' ? pane.linux : undefined;
  let result, io;
  try {
    io = devices(pane.el, linux);
    result = await compiler.start(source, format, options, { modules, packages, cases, target: pane.target, linux }, io);
  } catch (error) {
    compiler.failure = error;
  } finally {
    io?.close(!!result);
  }
  if (result) {
    if (rev === revision && options === effective(pane)) {
      for (const issue of result.diagnostics) issue.location = sourceLocation(issue, result.stderr);
      if (format === 'run' && compiler.engine === 'Nim' && result.code && !result.diagnostics.some(d => d.level === 'Error')) {
        result.runtime = runtimeLocation(result.stderr);
      }
    }
    pane.result = { ...result, revision: rev, flags: options };
    // A faster worker must not determine which compiler's fix is shown.
    if (!batch && rev === revision) highlightError([pane]);
  }
  update();
}

function highlightError(list) {
  for (const pane of list) {
    const { compiler, result } = pane;
    if (!current(pane, result)) continue;
    const error = result?.diagnostics.find(d => d.level === 'Error' && d.location) || result?.runtime;
    if (error) return showProblem(compiler.name, error);
  }
}

function stop() {
  batch?.abort();
  for (const pane of panes) pane.compiler.request?.abort();
}

run.onclick = async () => {
  if (batch || panes.some(p => p.compiler.stage)) return stop();
  if (panes.some(p => p.unavailable)) return;
  view('results');
  batch = new AbortController();
  const input = snapshot(), rev = revision;
  try {
    await Promise.all(panes.map(pane => execute(pane, input, rev)));
  } finally {
    if (!batch.signal.aborted && rev === revision) highlightError(panes);
    batch = null;
    update();
  }
};
document.addEventListener('keydown', e => {
  if (e.altKey && e.shiftKey && e.code === 'KeyF' && !$('dialog[open]') && !e.repeat) {
    e.preventDefault();
    formatDocument(editor, notice);
  }
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !$('dialog[open]') && !e.repeat) {
    e.preventDefault();
    run.click();
  }
});

let currentUrl, position = 0, selected = [], savedLayout;
function loadPanes(layout) {
  panes.forEach(clearHighlights);
  panes.length = 0;
  $('#panes').replaceChildren();
  for (const item of layout) {
    addPane(compilers.find(c => c.id === item.id), item.format, item);
  }
  if (!panes.length && packageNames().length) addPane(compilers.find(c => c.engine === 'Nim'));
  if (!panes.length) {
    addPane(compilers[0]);
    addPane(compilers.find(c => c.engine !== compilers[0].engine));
  }
}

// Only narrow the comparison for engine-specific examples. Restore the
// original versions and formats unless the user has since changed the panes.
$('#examples').onchange = ({ target }) => {
  const option = target.selectedOptions[0];
  const engine = option.parentElement.dataset.engine;
  if (engine) {
    savedLayout ??= layout().map((item, i) => ({ ...item, engine: panes[i].compiler.engine }));
    const formats = option.dataset.formats?.split(' ');
    const matching = savedLayout.filter(item => item.engine === engine).map(item => ({
      ...item,
      format: formats && !formats.includes(item.format) ? 'run' : item.format,
      linux: option.dataset.runtime === 'wasi' ? undefined : item.linux,
    }));
    loadPanes(matching.length ? matching : [{ id: compilers.find(c => c.engine === engine).id }]);
  } else if (savedLayout) {
    loadPanes(savedLayout);
    savedLayout = null;
  }
  project.show('main.nim');
  editor.setValue(examples[target.value]);
  target.value = '';
  editor.focus();
};

function wouldDiscard(link) {
  const cases = JSON.stringify(input.snapshot());
  return project.wouldDiscard(link.files) ||
    (cases !== cleanInputs && cases !== JSON.stringify(link.inputs)) ||
    (flags !== cleanFlags && flags !== link.flags) ||
    (paneEdits && JSON.stringify(layout()) !== JSON.stringify(link.selected));
}

function applyState(link) {
  closeRegression?.();
  applying = true;
  stop();
  flagDialog.close();
  clearLesson();
  paneEdits = false;
  input.reset(link.inputs);
  cleanInputs = JSON.stringify(link.inputs);
  cleanFlags = link.flags;
  setFlags(cleanFlags);
  savedLayout = null;
  project.reset(link.files);
  if (selectPackages(link.packages ?? (embedded ? [] : null), link.locks)) notice('Open Packages to review unresolved dependencies.');
  selected = link.selected;
  if (compilers.length) loadPanes(selected);
  applying = false;
  view('editor');
}

function loadState(state) {
  const link = validateState(state);
  if (wouldDiscard(link) && !confirm('Discard unsaved changes and open this project?')) return false;
  projects?.flush();
  currentUrl = location.href.split('#')[0];
  history.replaceState({ nimplayPosition: position }, '', currentUrl);
  projects?.openedLink();
  applyState(link);
  projects?.changed();
  return true;
}

async function navigate() {
  // A cancelled Back/Forward returns to the current entry.
  const destination = location.href;
  if (destination === currentUrl) return;
  const next = history.state?.nimplayPosition ?? (currentUrl ? position + 1 : 0);
  let link;
  try { link = await readLink(location.hash, examples.squares); }
  catch { notice('Invalid share link'); }
  if (location.href !== destination) return;
  if (!link && !currentUrl && location.hash) {
    history.replaceState(history.state, '', location.href.split('#')[0]);
    return navigate();
  }
  let draft = projects?.readDraft(!currentUrl);
  if (draft) {
    try { link = validateState(JSON.parse(draft.text)); }
    catch { draft = null; notice('Invalid local draft'); }
  }
  if (!link || (wouldDiscard(link) && !confirm('Discard unsaved changes and open the shared code?'))) {
    if (currentUrl && position !== next) history.go(position - next);
    else {
      currentUrl ??= location.href.split('#')[0];
      history.replaceState({ ...history.state, nimplayPosition: position }, '', currentUrl);
    }
    return;
  }
  projects?.flush();
  currentUrl = destination;
  position = next;
  history.replaceState({ ...history.state, nimplayPosition: position }, '');
  projects?.openedLink(draft);
  applyState(link);
}
initOffline();
await initPackages(() => { clearProblem(); revised(); });
if (!embedded) projects = initProjects({ getState, loadState, notice });
window.addEventListener('hashchange', navigate);
await navigate();

try {
  compilers = await catalog(update);
  for (const c of compilers[0]?.store.inventory || []) installRow(c);
  $('#linux-notices').hidden = !compilers.some(c => c.supportsLinux);
  initExamples(loadState, compilers);
  for (const group of document.querySelectorAll('#examples [data-engine]')) {
    group.disabled = !compilers.some(c => c.engine === group.dataset.engine);
  }
  loadPanes(selected);
  const navigation = initNavigation({ editor, project, notice, compilers, view, current: () => panes[0].compiler });
  initCommands({
    navigation, view, copy, notice, format: () => formatDocument(editor, notice), share: () => shareURL(getState()),
  });
  closeRegression = initRegression({
    compilers, copy, notice,
    snapshot: () => ({ ...snapshot(), flags: regressionFlags() }),
    issueLink: (ids, format) => shareURL({
      ...getState(), flags: regressionFlags(), selected: ids.map(id => ({
        id, format, revision: compilers.find(c => c.id === id).revision,
      })),
    }),
  });
} catch (error) {
  $('#panes').textContent = $('#inventory').textContent = error.message;
  view('results');
}
