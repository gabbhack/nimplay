import { main, checkName } from '../domain/project.ts';

// One CodeMirror document per module: switching files preserves cursors, undo
// histories and clean marks, and never changes the compilation entry point.
const $ = (selector) => document.querySelector(selector);
export function createProject(editor) {
  const docs = new Map([[main, editor.getDoc()]]);
  const tabs = $('#file-tabs');
  const dialog = $('#file-dialog');
  const input = $('#file-name');
  const error = $('#file-error');
  let current = main,
    renaming = null,
    structureChanged = false;

  const tree = document.createElement('dialog');
  tree.id = 'file-tree';
  tree.setAttribute('aria-label', 'Project files');
  tree.innerHTML = `<div class="toolbar"><h2>Project files</h2><div class="spacer"></div>
    <button aria-label="Close"><svg><use href="#close"/></svg></button></div><div class="tree"></div>`;
  document.body.append(tree);
  tree.querySelector('button').onclick = () => tree.close();
  const browse = document.createElement('button');
  browse.setAttribute('aria-haspopup', 'dialog');
  browse.onclick = () => {
    show(current);
    tree.showModal();
    buttons.get(current).focus();
  };
  const buttons = new Map();

  function revealTab() {
    buttons.get(current)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const observer = new ResizeObserver(revealTab);
  observer.observe(tabs);

  function show(name, focus = false) {
    current = name;
    if (editor.getDoc() !== docs.get(name)) editor.swapDoc(docs.get(name));
    for (const [path, tab] of buttons) tab.setAttribute('aria-pressed', path === name);
    browse.textContent = `▾ ${docs.size} files · ${name}`;
    browse.title = `Browse project files · ${name}`;
    for (
      let folder = buttons.get(name).parentElement;
      folder.tagName === 'DETAILS';
      folder = folder.parentElement
    ) {
      folder.open = true;
    }
    $('#rename-file').hidden = $('#delete-file').hidden = name === main;
    revealTab();
    if (focus) editor.focus();
  }

  function refresh(name, changed = true) {
    tree.close();
    tabs.replaceChildren();
    buttons.clear();
    const list = tree.querySelector('.tree');
    list.replaceChildren();
    const folders = new Map(),
      grouped = docs.size > 5;
    if (grouped) tabs.append(browse);
    for (const path of docs.keys()) {
      let parent = tabs,
        filename = path;
      if (grouped) {
        parent = list;
        const parts = path.split('/');
        filename = parts.pop();
        let prefix = '';
        for (const part of parts) {
          prefix += part + '/';
          if (!folders.has(prefix)) {
            const dir = document.createElement('details');
            const label = document.createElement('summary');
            label.textContent = part;
            dir.append(label);
            dir.open = true;
            parent.append(dir);
            folders.set(prefix, dir);
          }
          parent = folders.get(prefix);
        }
      }
      const tab = document.createElement('button');
      tab.textContent = filename;
      tab.title = path;
      tab.onclick = () => {
        tree.close();
        show(path, true);
      };
      buttons.set(path, tab);
      parent.append(tab);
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
    if (!structureChanged && [...docs.values()].every((doc) => doc.isClean())) return false;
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
  dialog.querySelector('form').onsubmit = (event) => {
    event.preventDefault();
    let name = input.value.trim();
    if (!name.endsWith('.nim')) name += '.nim';
    if (renaming === name) return dialog.close();
    const others = new Map(docs);
    if (renaming) others.delete(renaming);
    try {
      checkName(name, others);
    } catch (e) {
      error.textContent = e.message;
      input.focus();
      return;
    }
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
  function destroy() {
    observer.disconnect();
    tree.remove();
  }
  return {
    destroy,
    docs,
    get current() {
      return current;
    },
    snapshot,
    show,
    reset,
    wouldDiscard,
  };
}
