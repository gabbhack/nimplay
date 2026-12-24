import type { Doc, Editor, Position } from 'codemirror';
import type { Installation } from '../infrastructure/compiler-cache.ts';
import { CodeMirror } from './codemirror.ts';
import { element } from './dom.ts';
import type { createProject } from './project.ts';
import { mb } from '../application/run-job.ts';
import { readStdlib } from '../infrastructure/catalog.ts';

type Project = ReturnType<typeof createProject>;
interface Token extends Position {
  word: string;
  indent?: number;
}
interface Reference {
  path: string;
  alias: string;
  file: string | undefined;
  include: boolean;
  tokens: Token[];
  only?: boolean;
  names?: Set<string>;
}
interface Definition extends Position {
  file: string;
  name: string;
  exported: boolean;
  nested: boolean;
}
type Destination = Definition | { file: string; line?: never; ch?: never; nested?: never };
interface Navigation {
  editor: Editor;
  project: Project;
  notice: (message: string) => void;
  compilers: () => Installation[];
  view: (name: 'editor') => void;
  current: () => { id: string };
}

// Project navigation is lexical. Never compile, fetch a path from the source,
// or pick one overload based on its spelling.
function nameKey(word: string) {
  if (word.startsWith('`')) word = word.slice(1, -1);
  return (
    word.slice(0, 1) +
    word
      .slice(1)
      .replaceAll('_', '')
      .replace(/[A-Z]/g, (c) => c.toLowerCase())
  );
}
const identifier = /^(?:[a-zA-Z_\u0080-\uFFFF][\w\u0080-\uFFFF]*|`[^`]+`)$/;

function* statements(doc: Doc) {
  // Keep CodeMirror's UTF-16 columns. Comment and string contents must not
  // create edges, even in nested Nim docs or multiline example programs.
  const lex =
    /\s+|##?\[|#.*|"""|[\w\u0080-\uFFFF]+"(?!"")(?:""|[^"])*"?|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])'|`[^`]*`|[\w\u0080-\uFFFF]+|./g;
  let skip: RegExp | null = null,
    depth = 0,
    row: Token[] = [];
  for (let line = 0; line < doc.lineCount(); line++) {
    const text = doc.getLine(line);
    let ch = 0;
    while (ch < text.length) {
      const pattern: RegExp = skip || lex;
      pattern.lastIndex = ch;
      const match = pattern.exec(text);
      if (!match) break;
      ch = pattern.lastIndex;
      const word = match[0];
      if (skip) {
        depth += word[0] === '#' ? 1 : -1;
        if (!depth) skip = null;
        continue;
      }
      if (word === '#[' || word === '##[' || word === '"""') {
        skip = word === '#[' ? /#\[|\]#/g : word === '##[' ? /##\[|\]##/g : /"""(?!")/g;
        depth = 1;
      } else if (word === ';') {
        if (row.length) yield row;
        row = [];
      } else if (!/^[\s#]/.test(word)) {
        row.push({ word, line, ch: match.index });
      }
    }
    if (row.length && !['import', 'include', 'from', ',', '[', '/'].includes(row.at(-1)?.word ?? '')) {
      yield row;
      row = [];
    }
  }
  if (row.length) yield row;
}

function resolve(docs: Project['docs'], file: string, path: string) {
  if (/^(?:pkg|std)\//.test(path) || path.startsWith('/')) return;
  if (!path.endsWith('.nim')) path += '.nim';
  const parts = file.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.pop()) return;
    } else if (part !== '.') parts.push(part);
  }
  const local = parts.join('/');
  if (docs.has(local)) return local;
  if (!path.startsWith('.') && docs.has(path)) return path;
}

function imports(row: Token[], file: string, docs: Project['docs']) {
  const kind = row[0]?.word,
    refs: Reference[] = [];
  let i = 1,
    prefix = '';
  while (i < row.length) {
    const start = i;
    while (i < row.length && ![',', '[', ']', 'as', 'except', 'import', '{'].includes(row[i]?.word ?? ''))
      i++;
    if (i === start) break;
    const path =
      prefix +
      row
        .slice(start, i)
        .map((t) => t.word)
        .join('')
        .replace(/^"([^"]+)"$/, '$1');
    if (row[i]?.word === '[') {
      prefix = path;
      i++;
      continue;
    }
    let alias = path.slice(path.lastIndexOf('/') + 1).replace(/\.nim$/, '');
    const rename = row[i + 1];
    if (row[i]?.word === 'as' && rename) {
      alias = rename.word;
      i += 2;
    }
    const ref: Reference = {
      path,
      alias: nameKey(alias),
      file: resolve(docs, file, path),
      include: kind === 'include',
      tokens: row.slice(start, i),
    };
    refs.push(ref);
    if (kind === 'from' || row[i]?.word === 'except') {
      ref.only = kind === 'from';
      ref.names = new Set(row.slice(i + 1).map((t) => nameKey(t.word)));
      break;
    }
    if (row[i]?.word === ']') {
      prefix = '';
      i++;
    }
    if (row[i++]?.word !== ',') break;
  }
  return refs;
}

function scan(project: Project, file: string, cursor?: Position) {
  const doc = project.documentFor(file),
    refs: Reference[] = [],
    definitions: Definition[] = [];
  let block: Token | undefined,
    hit: Token | undefined,
    qualifier: string | undefined,
    module = false,
    from: Reference | undefined;
  for (const row of statements(doc)) {
    const head = row[0];
    if (!head) continue;
    if (block && head.ch <= block.ch) block = undefined;
    if (cursor && head.line <= cursor.line && (row.at(-1)?.line ?? head.line) >= cursor.line) {
      const index = row.findIndex(
        (t) =>
          t.line === cursor.line &&
          t.ch <= cursor.ch &&
          cursor.ch <= t.ch + t.word.length &&
          (identifier.test(t.word) || t.word.startsWith('"')),
      );
      if (index >= 0) {
        hit = row[index];
        if (row[index - 1]?.word === '.') qualifier = nameKey(row[index - 2]?.word || '.');
        module = row[index + 1]?.word === '.';
      }
    }
    const start = row.findIndex(
      (t, i) => (!i || row[i - 1]?.word === ':') && ['from', 'import', 'include'].includes(t.word),
    );
    if (start >= 0) {
      const found = imports(row.slice(start), file, project.docs);
      if (hit && row.includes(hit) && row[start]?.word === 'from') from = found[0];
      for (const ref of found) refs.push(ref);
      continue;
    }
    const section = /^(?:let|const|type|var)$/.test(head.word);
    if (section && row.length === 1) {
      block = head;
      continue;
    }
    const routine = /^(?:proc|func|method|iterator|converter|macro|template)$/.test(head.word);
    if (!section && !routine) {
      if (!block) continue;
      block.indent ??= head.ch;
      if (head.ch !== block.indent) continue;
    }
    const nested = (section || routine ? head.ch : (block?.ch ?? 0)) > 0;
    let i = section || routine ? 1 : 0;
    for (let token = row[i]; token && identifier.test(token.word); token = row[i]) {
      i++;
      const exported = row[i]?.word === '*';
      if (exported) i++;
      definitions.push({ file, line: token.line, ch: token.ch, name: nameKey(token.word), exported, nested });
      if (routine || row[i++]?.word !== ',') break;
    }
  }
  return { refs, definitions, hit, qualifier, module, from };
}

function panel(id: string, title: string) {
  const dialog = document.createElement('dialog');
  dialog.id = id;
  dialog.setAttribute('aria-labelledby', id + '-title');
  dialog.innerHTML = `<div class="toolbar"><h2></h2><div class="spacer"></div>
    <button aria-label="Close"><svg><use href="#close"/></svg></button></div>`;
  const heading = element('h2', HTMLElement, dialog);
  heading.id = id + '-title';
  heading.textContent = title;
  element('button', HTMLButtonElement, dialog).onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  return dialog;
}

export function initNavigation({ editor, project, notice, compilers, view, current }: Navigation) {
  function jump({ file, line, ch }: Destination) {
    view('editor');
    project.show(file, true);
    if (line === undefined) return;
    editor.setCursor({ line, ch });
    editor.scrollIntoView({ line, ch }, 80);
  }

  function choose(matches: Destination[], ambiguous = false) {
    if (!matches.length) {
      notice('No matching project definition found.');
      return;
    }
    if (matches.length === 1 && !ambiguous && matches[0] && !matches[0].nested) {
      jump(matches[0]);
      return;
    }
    const dialog = panel('definitions', 'Possible definitions');
    for (const match of matches) {
      const { file, line } = match;
      const button = document.createElement('button');
      button.textContent = file;
      if (line !== undefined) {
        button.textContent += `:${line + 1}`;
        const code = document.createElement('code');
        code.textContent = project.documentFor(file).getLine(line).trim();
        button.append(code);
      }
      button.onclick = () => {
        dialog.close();
        jump(match);
      };
      dialog.append(button);
    }
    dialog.showModal();
  }

  function definition() {
    const { refs, definitions, hit, qualifier, module, from } = scan(
      project,
      project.current,
      editor.getCursor(),
    );
    if (!hit) {
      notice('Place the cursor on a name or module path.');
      return;
    }
    const name = nameKey(hit.word);
    const direct = refs.filter((ref) => ref.tokens.includes(hit) || (module && ref.alias === name));
    if (direct.length) {
      if (direct.length === 1 && direct[0]?.path.startsWith('std/')) {
        stdlib(direct[0].path.slice(4));
        return;
      }
      choose(
        direct.flatMap(({ file }) => (file ? [{ file }] : [])),
        direct.length > 1,
      );
      return;
    }
    const matches = qualifier || from ? [] : definitions.filter((d) => d.name === name);
    const files = new Map<string, boolean>();
    const visible = qualifier
      ? refs.filter((ref) => ref.alias === qualifier)
      : refs.filter((ref) => (!from || ref === from) && (!ref.names || ref.names.has(name) === ref.only));
    for (const ref of visible) {
      if (!ref.file) continue;
      files.set(ref.file, ref.include || !!files.get(ref.file));
    }
    for (const [file, include] of files) {
      for (const d of scan(project, file).definitions) {
        if (d.name === name && (d.exported || include)) matches.push(d);
      }
    }
    choose(matches, !!qualifier && visible.length > 1);
  }

  function graph() {
    const dialog = panel('module-graph', 'Module dependency graph');
    drawGraph(dialog, project, (file) => {
      dialog.close();
      jump({ file });
    });
  }

  function stdlib(query = '') {
    const available = compilers();
    if (!available.length) {
      notice('Compiler catalog unavailable.');
      return;
    }
    const dialog = panel('standard-library', 'Standard library');
    libraryBrowser(dialog, available, current(), query);
  }

  editor.on('filesChanged', () =>
    document.querySelector<HTMLDialogElement>('#definitions[open], #module-graph[open]')?.close(),
  );
  return {
    definition,
    graph,
    get stdlib() {
      return compilers().length ? stdlib : undefined;
    },
  };
}

interface ModuleNode {
  file: string;
  imports: Set<string>;
  external: Set<string>;
  incoming: string[];
  depth?: number;
  x: number;
  y: number;
}
function drawGraph(dialog: HTMLDialogElement, project: Project, open: (file: string) => void) {
  const nodes = new Map<string, ModuleNode>();
  function nodeFor(file: string) {
    const node = nodes.get(file);
    if (!node) throw Error(`Unknown module: ${file}`);
    return node;
  }
  for (const file of project.docs.keys()) {
    const { refs } = scan(project, file);
    const imports = new Set(refs.map((ref) => ref.file).filter((file) => file !== undefined));
    const external = new Set(refs.filter((ref) => !ref.file).map((ref) => ref.path));
    nodes.set(file, { file, imports, external, incoming: [], x: 0, y: 0 });
  }
  // Place dependencies to the right of their importers. A temporary zero
  // gives a back edge a finite depth, including cycles outside main.nim.
  function depth(node: ModuleNode): number {
    if (node.depth !== undefined) return node.depth;
    node.depth = 0;
    for (const file of node.imports) {
      const child = nodeFor(file);
      child.incoming.push(node.file);
      node.depth = Math.max(node.depth, 1 + depth(child));
    }
    return node.depth;
  }
  const levels: ModuleNode[][] = [];
  for (const node of nodes.values()) (levels[depth(node)] ??= []).push(node);
  const columns = levels.filter(Boolean);
  const rows = Math.max(...columns.map((column) => column.length));
  const width = columns.length * 224,
    height = rows * 64 + 64;
  const box = document.createElement('div');
  box.className = 'graph-scroll';
  box.innerHTML = `<div class="graph-canvas"><svg aria-hidden="true">
    <defs><marker id="import-arrow" viewBox="0 0 8 8" refX="8" refY="4" markerWidth="6" markerHeight="6"
      orient="auto"><path d="M0 0L8 4L0 8Z" fill="context-stroke" stroke="none"/></marker></defs>
    </svg></div>`;
  const canvas = element('.graph-canvas', HTMLDivElement, box),
    svg = canvas.querySelector('svg'),
    edges: { path: SVGPathElement; a: ModuleNode; b: ModuleNode }[] = [];
  if (!svg) throw Error('Missing graph canvas.');
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const detail = document.createElement('footer');
  detail.setAttribute('role', 'status');
  function trace(node: ModuleNode) {
    for (const { path, a, b } of edges) path.classList.toggle('related', node === a || node === b);
    detail.textContent =
      node.file +
      ' · Imports ' +
      ([...node.imports].join(', ') || 'none') +
      ' · Imported by ' +
      (node.incoming.join(', ') || 'none');
    if (node.external.size)
      detail.textContent += ' · External or unresolved ' + [...node.external].join(', ');
  }
  for (const [level, column] of columns.entries()) {
    for (const [i, node] of column.entries()) {
      node.x = width - 224 * (level + 1) + 30;
      node.y = height / 2 + (i - (column.length - 1) / 2) * 64;
      const button = document.createElement('button');
      button.style.left = `${node.x}px`;
      button.style.top = `${node.y - 20}px`;
      button.textContent = button.title = node.file;
      if (node.file === project.current) button.setAttribute('aria-current', 'true');
      button.onclick = () => open(node.file);
      button.onpointerenter = button.onfocus = () => trace(node);
      canvas.append(button);
    }
  }
  for (const a of nodes.values()) {
    for (const file of a.imports) {
      const b = nodeFor(file);
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      const x = a.x + 164;
      if (b.x === x + 60) {
        path.setAttribute('d', `M${x},${a.y} C${x + 30},${a.y} ${b.x - 30},${b.y} ${b.x},${b.y}`);
      } else {
        // Route over or under intervening files, away from direct arrows.
        const below = b.x < x || (depth(a) - depth(b)) % 2;
        const lane = below ? height - 16 : 16,
          dy = below ? 11 : -11;
        path.setAttribute('d', `M${x},${a.y + dy} h16 V${lane} H${b.x - 16} V${b.y + dy} h16`);
      }
      svg.append(path);
      edges.push({ path, a, b });
    }
  }
  const help = document.createElement('div');
  help.className = 'graph-help';
  help.textContent = 'File → import or include · All conditional branches · Select a file to open';
  dialog.append(help, box, detail);
  trace(nodeFor(project.current));
  dialog.showModal();
  element('[aria-current]', HTMLButtonElement, canvas).focus();
}

async function libraryFiles(compiler: Installation, signal: AbortSignal) {
  const decoder = new TextDecoder();
  if (compiler.engine === 'Nim') {
    const index: unknown = JSON.parse(decoder.decode(await compiler.readFile('stdlib.json', signal)));
    return readStdlib(index, await compiler.readFile('nim.data', signal));
  }
  const zipped = new Blob([await compiler.readFile('stdlib.gz', signal)]).stream();
  const raw = await new Response(zipped.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const bytes = new Uint8Array(raw);
  const header = bytes.indexOf(10);
  const sizes: unknown = JSON.parse(decoder.decode(bytes.subarray(0, header)));
  if (!sizes || typeof sizes !== 'object' || Array.isArray(sizes)) throw Error('Invalid library header.');
  const files = new Map<string, Uint8Array>();
  let offset = header + 1;
  for (const name of Object.keys(sizes)) {
    const size: unknown = Reflect.get(sizes, name);
    if (
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      offset + size > bytes.byteLength
    )
      throw Error('Invalid library offsets.');
    if (name.startsWith('/nimony/lib/') && name.endsWith('.nim')) {
      files.set(name.slice('/nimony/lib/'.length), bytes.subarray(offset, offset + size));
    }
    offset += size;
  }
  if (!files.size) throw Error('This compiler has no bundled Nim sources.');
  return files;
}

function libraryBrowser(
  dialog: HTMLDialogElement,
  compilers: Installation[],
  current: { id: string },
  query: string,
) {
  const controls = document.createElement('div');
  controls.className = 'library-tools';
  controls.innerHTML = `<select aria-label="Library version"></select>
    <button>Load sources</button><span role="status"></span>`;
  const version = element('select', HTMLSelectElement, controls);
  const load = element('button', HTMLButtonElement, controls);
  const status = element('span', HTMLElement, controls);
  function selectedCompiler() {
    const compiler = compilers[version.selectedIndex];
    if (!compiler) throw Error('Select a compiler.');
    return compiler;
  }
  const browser = document.createElement('div');
  browser.className = 'library-browser';
  dialog.append(controls, browser);
  for (const c of compilers) version.append(new Option(c.label, c.id, false, c.id === current.id));
  function reset() {
    browser.replaceChildren();
    browser.hidden = true;
    load.hidden = false;
    const compiler = selectedCompiler();
    const parts = compiler.engine === 'Nimony' ? ['stdlib.gz'] : ['nim.data', 'stdlib.json'];
    const size = compiler.files.reduce((sum, f) => sum + (parts.includes(f.name) ? f.size : 0), 0);
    status.textContent = `Download up to ${mb(size)} · Uses cached files when available`;
  }
  version.onchange = reset;
  reset();
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort());
  load.onclick = async () => {
    version.disabled = load.disabled = true;
    status.textContent = 'Loading sources…';
    try {
      const files = await libraryFiles(selectedCompiler(), controller.signal);
      if (!dialog.open) return;
      load.hidden = true;
      browser.hidden = false;
      browser.innerHTML = `<div class="library-modules">
        <input type="search" aria-label="Filter modules" placeholder="Filter modules" spellcheck="false" autocomplete="off">
        <select size="12" aria-label="Library module"></select></div>
        <div class="library-view"><strong></strong><div></div></div>`;
      const filter = element('input', HTMLInputElement, browser);
      const modules = element('select', HTMLSelectElement, browser);
      const title = element('strong', HTMLElement, browser);
      const source = element('.library-view > div', HTMLDivElement, browser);
      const viewer = CodeMirror(source, {
        mode: 'nim',
        theme: 'nimplay',
        readOnly: true,
        lineNumbers: true,
        lineWrapping: true,
        ariaLabel: 'Library source',
        tabSize: 2,
        indentUnit: 2,
      });
      const paths = [...files.keys()].sort();
      const decoder = new TextDecoder();
      function show() {
        const path = modules.value;
        title.textContent = path || 'No matching modules';
        viewer.swapDoc(new CodeMirror.Doc(path ? decoder.decode(files.get(path)) : '', 'nim'));
      }
      function search() {
        const q = filter.value.trim().toLowerCase();
        const found = paths.filter((path) => path.toLowerCase().includes(q));
        modules.replaceChildren(...found.map((path) => new Option(path, path)));
        const exact = q ? q.replace(/\.nim$/, '') + '.nim' : 'system.nim';
        modules.value =
          found.find((path) => path.split('/').at(-1)?.toLowerCase() === exact) || found[0] || '';
        status.textContent = `${found.length} of ${paths.length} modules · Read-only`;
        show();
      }
      modules.onchange = show;
      filter.oninput = search;
      filter.value = query;
      search();
      filter.focus();
    } catch (error) {
      reset();
      status.textContent += ' · ' + (error instanceof Error ? error.message : String(error));
    } finally {
      version.disabled = load.disabled = false;
    }
  };
  dialog.showModal();
}
