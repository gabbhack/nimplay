// One CodeMirror document per module: switching files preserves cursors, undo
// histories and clean marks, and never changes the compilation entry point.
const $ = selector => document.querySelector(selector);
const main = 'main.nim';
const maxFiles = 64;
const modulePath = /^(?:[a-z][a-z0-9_]*\/)*[a-z][a-z0-9_]*\.nim$/i;

function checkName(name, docs) {
  if (typeof name !== 'string' || name.length > 200 || !modulePath.test(name)) {
    throw Error('Use a relative module name, for example helpers.nim or lib/mathutils.nim.');
  }
  if (docs.has(name)) throw Error('This file already exists.');
  if (docs.size >= maxFiles) throw Error(`Projects can have up to ${maxFiles} files.`);
}

// Validate the entire untrusted fragment before replacing any open document.
export function readProject(source, modules) {
  const files = new Map([[main, source]]);
  if (!Array.isArray(modules)) throw Error('Invalid project.');
  for (const pair of modules) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[1] !== 'string') throw Error('Invalid module.');
    checkName(pair[0], files);
    files.set(...pair);
  }
  return files;
}

export function createProject(editor) {
  const docs = new Map([[main, editor.getDoc()]]);
  const tabs = $('#file-tabs');
  const dialog = $('#file-dialog');
  const input = $('#file-name');
  const error = $('#file-error');
  let current = main, renaming = null, structureChanged = false;

  function revealTab() {
    tabs.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  new ResizeObserver(revealTab).observe(tabs);

  function show(name, focus = false) {
    current = name;
    if (editor.getDoc() !== docs.get(name)) editor.swapDoc(docs.get(name));
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', tab.textContent === name);
    $('#rename-file').hidden = $('#delete-file').hidden = name === main;
    revealTab();
    if (focus) editor.focus();
  }

  function refresh(name, changed = true) {
    tabs.replaceChildren();
    for (const path of docs.keys()) {
      const tab = document.createElement('button');
      tab.textContent = tab.title = path;
      tab.onclick = () => show(path, true);
      tabs.append(tab);
    }
    structureChanged = changed;
    show(name, changed);
    CodeMirror.signal(editor, 'filesChanged');
  }

  function reset(files) {
    dialog.close();
    docs.clear();
    for (const [file, text] of files) docs.set(file, new CodeMirror.Doc(text, 'nim'));
    refresh(main, false);
  }

  function wouldDiscard(files) {
    if (!structureChanged && [...docs.values()].every(doc => doc.isClean())) return false;
    return files.size !== docs.size || [...docs].some(([name, doc]) => files.get(name) !== doc.getValue());
  }

  function ask(rename) {
    // A worker can report an error and select another tab while this is open.
    if (rename && current === main) return;
    renaming = rename ? current : null;
    $('#file-title').textContent = rename ? 'Rename file' : 'New file';
    $('#save-file').textContent = rename ? 'Rename' : 'Create';
    input.value = rename ? current : '';
    error.textContent = '';
    dialog.showModal();
    input.select();
  }
  $('#add-file').onclick = () => ask(false);
  $('#rename-file').onclick = () => ask(true);
  $('#cancel-file').onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    let name = input.value.trim();
    if (!name.endsWith('.nim')) name += '.nim';
    if (renaming === name) return dialog.close();
    const others = new Map(docs);
    if (renaming) others.delete(renaming);
    try { checkName(name, others); }
    catch (e) { error.textContent = e.message; input.focus(); return; }
    const doc = renaming ? docs.get(renaming) : new CodeMirror.Doc('', 'nim');
    if (renaming) docs.delete(renaming);
    docs.set(name, doc);
    dialog.close();
    refresh(name);
  };
  $('#delete-file').onclick = () => {
    if (current === main || !confirm(`Delete ${current}?`)) return;
    docs.delete(current);
    refresh(main);
  };

  function snapshot() {
    const modules = [];
    for (const [path, doc] of docs) if (path !== main) modules.push([path, doc.getValue()]);
    return { source: docs.get(main).getValue(), modules };
  }
  refresh(main, false);
  return { docs, snapshot, show, reset, wouldDiscard };
}
