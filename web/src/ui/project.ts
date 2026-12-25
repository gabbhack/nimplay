import type { Editor } from 'codemirror';
import { CodeMirror } from './codemirror.ts';
import { element as $ } from './dom.ts';
import { main, checkName } from '../domain/project.ts';

// One CodeMirror document per module: switching files preserves cursors, undo
// histories and clean marks, and never changes the compilation entry point.
export function createProject(editor: Editor) {
  const docs = new Map([[main, editor.getDoc()]]);
  const tabs = $('#file-tabs');
  const dialog = $('#file-dialog', HTMLDialogElement);
  const input = $('#file-name', HTMLInputElement);
  const error = $('#file-error');
  let current: string = main,
    renaming: string | null = null,
    structureChanged = false;

  const tree = document.createElement('dialog');
  tree.id = 'file-tree';
  tree.setAttribute('aria-label', 'Project files');
  tree.innerHTML = `<div class="toolbar"><h2>Project files</h2><div class="spacer"></div>
    <button aria-label="Close"><svg><use href="#close"/></svg></button></div><div class="tree"></div>`;
  document.body.append(tree);
  $('button', HTMLElement, tree).onclick = () => tree.close();
  const browse = document.createElement('button');
  browse.setAttribute('aria-haspopup', 'dialog');
  browse.onclick = () => {
    show(current);
    tree.showModal();
    buttons.get(current)?.focus();
  };
  const buttons = new Map<string, HTMLButtonElement>();

  function documentFor(name: string) {
    const doc = docs.get(name);
    if (!doc) throw Error(`Unknown module: ${name}`);
    return doc;
  }

  function revealTab() {
    buttons.get(current)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const observer = new ResizeObserver(revealTab);
  observer.observe(tabs);

  function show(name: string, focus = false) {
    current = name;
    const doc = documentFor(name);
    if (editor.getDoc() !== doc) editor.swapDoc(doc);
    for (const [path, tab] of buttons) tab.setAttribute('aria-pressed', String(path === name));
    browse.textContent = `▾ ${docs.size} files · ${name}`;
    browse.title = `Browse project files · ${name}`;
    for (
      let folder = buttons.get(name)?.parentElement;
      folder instanceof HTMLDetailsElement;
      folder = folder.parentElement
    ) {
      folder.open = true;
    }
    $('#rename-file').hidden = $('#delete-file').hidden = name === main;
    revealTab();
    if (focus) editor.focus();
  }

  function refresh(name: string, changed = true) {
    tree.close();
    tabs.replaceChildren();
    buttons.clear();
    const list = $('.tree', HTMLElement, tree);
    list.replaceChildren();
    const folders = new Map<string, HTMLDetailsElement>(),
      grouped = docs.size > 5;
    if (grouped) tabs.append(browse);
    for (const path of docs.keys()) {
      let parent = tabs,
        filename = path;
      if (grouped) {
        parent = list;
        const parts = path.split('/');
        filename = parts.pop() ?? path;
        let prefix = '';
        for (const part of parts) {
          prefix += part + '/';
          let dir = folders.get(prefix);
          if (!dir) {
            dir = document.createElement('details');
            const label = document.createElement('summary');
            label.textContent = part;
            dir.append(label);
            dir.open = true;
            parent.append(dir);
            folders.set(prefix, dir);
          }
          parent = dir;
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

  function reset(files: ReadonlyMap<string, string>) {
    dialog.close();
    docs.clear();
    for (const [file, text] of files) docs.set(file, new CodeMirror.Doc(text, 'nim'));
    refresh(main, false);
  }

  function wouldDiscard(files?: ReadonlyMap<string, string>) {
    if (!structureChanged && [...docs.values()].every((doc) => doc.isClean())) return false;
    return (
      !files ||
      files.size !== docs.size ||
      [...docs].some(([name, doc]) => files.get(name) !== doc.getValue())
    );
  }

  function ask(rename: boolean) {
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
  $('form', HTMLFormElement, dialog).onsubmit = (event) => {
    event.preventDefault();
    let name = input.value.trim();
    if (!name.endsWith('.nim')) name += '.nim';
    if (renaming === name) {
      dialog.close();
      return;
    }
    const others = new Map(docs);
    if (renaming) others.delete(renaming);
    try {
      checkName(name, others);
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : String(e);
      input.focus();
      return;
    }
    const doc = renaming ? documentFor(renaming) : new CodeMirror.Doc('', 'nim');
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
    const modules: [string, string][] = [];
    for (const [path, doc] of docs) if (path !== main) modules.push([path, doc.getValue()]);
    return { source: documentFor(main).getValue(), modules };
  }
  refresh(main, false);
  function destroy() {
    observer.disconnect();
    tree.remove();
  }
  return {
    destroy,
    docs,
    documentFor,
    get current() {
      return current;
    },
    snapshot,
    show,
    reset,
    wouldDiscard,
  };
}
