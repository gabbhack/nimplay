import { mb } from '../application/run-job.ts';
import { readStdlib } from '../infrastructure/catalog.ts';

// Project navigation is lexical. Never compile, fetch a path from the source,
// or pick one overload based on its spelling.
function nameKey(word) {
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

function* statements(doc) {
  // Keep CodeMirror's UTF-16 columns. Comment and string contents must not
  // create edges, even in nested Nim docs or multiline example programs.
  const lex =
    /\s+|##?\[|#.*|"""|[\w\u0080-\uFFFF]+"(?!"")(?:""|[^"])*"?|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])'|`[^`]*`|[\w\u0080-\uFFFF]+|./g;
  let skip,
    depth = 0,
    row = [];
  for (let line = 0; line < doc.lineCount(); line++) {
    const text = doc.getLine(line);
    let ch = 0;
    while (ch < text.length) {
      const pattern = skip || lex;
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
    if (row.length && !['import', 'include', 'from', ',', '[', '/'].includes(row.at(-1).word)) {
      yield row;
      row = [];
    }
  }
  if (row.length) yield row;
}

function resolve(docs, file, path) {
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

function imports(row, file, docs) {
  const kind = row[0].word,
    refs = [];
  let i = 1,
    prefix = '';
  while (i < row.length) {
    const start = i;
    while (i < row.length && ![',', '[', ']', 'as', 'except', 'import', '{'].includes(row[i].word)) i++;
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
    let alias = path
      .split('/')
      .at(-1)
      .replace(/\.nim$/, '');
    if (row[i]?.word === 'as' && row[i + 1]) {
      alias = row[i + 1].word;
      i += 2;
    }
    const ref = {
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

function scan(project, file, cursor) {
  const doc = project.docs.get(file),
    refs = [],
    definitions = [];
  let block, hit, qualifier, module, from;
  for (const row of statements(doc)) {
    const head = row[0];
    if (block && head.ch <= block.ch) block = null;
    if (cursor && head.line <= cursor.line && row.at(-1).line >= cursor.line) {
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
      (t, i) => (!i || row[i - 1].word === ':') && ['from', 'import', 'include'].includes(t.word),
    );
    if (start >= 0) {
      const found = imports(row.slice(start), file, project.docs);
      if (hit && row.includes(hit) && row[start].word === 'from') from = found[0];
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
    const nested = (section || routine ? head : block).ch > 0;
    let i = section || routine ? 1 : 0;
    while (row[i] && identifier.test(row[i].word)) {
      const token = row[i++];
      const exported = row[i]?.word === '*';
      if (exported) i++;
      definitions.push({ file, line: token.line, ch: token.ch, name: nameKey(token.word), exported, nested });
      if (routine || row[i++]?.word !== ',') break;
    }
  }
  return { refs, definitions, hit, qualifier, module, from };
}

function panel(id, title) {
  const dialog = document.createElement('dialog');
  dialog.id = id;
  dialog.setAttribute('aria-labelledby', id + '-title');
  dialog.innerHTML = `<div class="toolbar"><h2></h2><div class="spacer"></div>
    <button aria-label="Close"><svg><use href="#close"/></svg></button></div>`;
  const heading = dialog.querySelector('h2');
  heading.id = id + '-title';
  heading.textContent = title;
  dialog.querySelector('button').onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  return dialog;
}

export function initNavigation({ editor, project, notice, compilers, view, current }) {
  function jump({ file, line, ch }) {
    view('editor');
    project.show(file, true);
    if (line === undefined) return;
    editor.setCursor({ line, ch });
    editor.scrollIntoView({ line, ch }, 80);
  }

  function choose(matches, ambiguous = false) {
    if (!matches.length) return notice('No matching project definition found.');
    if (matches.length === 1 && !ambiguous && !matches[0].nested) return jump(matches[0]);
    const dialog = panel('definitions', 'Possible definitions');
    for (const match of matches) {
      const { file, line } = match;
      const button = document.createElement('button');
      button.textContent = file;
      if (line !== undefined) {
        button.textContent += ':' + (line + 1);
        const code = document.createElement('code');
        code.textContent = project.docs.get(file).getLine(line).trim();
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
    if (!hit) return notice('Place the cursor on a name or module path.');
    const name = nameKey(hit.word);
    const direct = refs.filter((ref) => ref.tokens.includes(hit) || (module && ref.alias === name));
    if (direct.length) {
      if (direct.length === 1 && direct[0].path.startsWith('std/')) return stdlib(direct[0].path.slice(4));
      return choose(
        direct.filter((ref) => ref.file),
        direct.length > 1,
      );
    }
    const matches = qualifier || from ? [] : definitions.filter((d) => d.name === name);
    const files = new Map();
    const visible = qualifier
      ? refs.filter((ref) => ref.alias === qualifier)
      : refs.filter((ref) => (!from || ref === from) && (!ref.names || ref.names.has(name) === ref.only));
    for (const ref of visible) {
      if (!ref.file) continue;
      files.set(ref.file, ref.include || files.get(ref.file));
    }
    for (const [file, include] of files) {
      for (const d of scan(project, file).definitions) {
        if (d.name === name && (d.exported || include)) matches.push(d);
      }
    }
    choose(matches, qualifier && visible.length > 1);
  }

  function graph() {
    const dialog = panel('module-graph', 'Module dependency graph');
    drawGraph(dialog, project, (file) => {
      dialog.close();
      jump({ file });
    });
  }

  function stdlib(query = '') {
    const dialog = panel('standard-library', 'Standard library');
    libraryBrowser(dialog, compilers, current(), query);
  }

  editor.on('filesChanged', () => document.querySelector('#definitions[open], #module-graph[open]')?.close());
  return { definition, graph, stdlib };
}

function drawGraph(dialog, project, open) {
  const nodes = new Map();
  for (const file of project.docs.keys()) {
    const { refs } = scan(project, file);
    const imports = new Set(refs.map((ref) => ref.file).filter(Boolean));
    const external = new Set(refs.filter((ref) => !ref.file).map((ref) => ref.path));
    nodes.set(file, { file, imports, external, incoming: [] });
  }
  // Place dependencies to the right of their importers. A temporary zero
  // gives a back edge a finite depth, including cycles outside main.nim.
  function depth(node) {
    if (node.depth !== undefined) return node.depth;
    node.depth = 0;
    for (const file of node.imports) {
      const child = nodes.get(file);
      child.incoming.push(node.file);
      node.depth = Math.max(node.depth, 1 + depth(child));
    }
    return node.depth;
  }
  const levels = [];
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
  const canvas = box.firstChild,
    svg = canvas.firstChild,
    edges = [];
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  const detail = document.createElement('footer');
  detail.setAttribute('role', 'status');
  function trace(node) {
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
      button.style.left = node.x + 'px';
      button.style.top = node.y - 20 + 'px';
      button.textContent = button.title = node.file;
      if (node.file === project.current) button.setAttribute('aria-current', 'true');
      button.onclick = () => open(node.file);
      button.onpointerenter = button.onfocus = () => trace(node);
      canvas.append(button);
    }
  }
  for (const a of nodes.values()) {
    for (const file of a.imports) {
      const b = nodes.get(file);
      const path = document.createElementNS(svg.namespaceURI, 'path');
      const x = a.x + 164;
      if (b.x === x + 60) {
        path.setAttribute('d', `M${x},${a.y} C${x + 30},${a.y} ${b.x - 30},${b.y} ${b.x},${b.y}`);
      } else {
        // Route over or under intervening files, away from direct arrows.
        const below = b.x < x || (a.depth - b.depth) % 2;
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
  trace(nodes.get(project.current));
  dialog.showModal();
  canvas.querySelector('[aria-current]').focus();
}

async function libraryFiles(compiler, signal) {
  const decoder = new TextDecoder();
  if (compiler.engine === 'Nim') {
    const index = JSON.parse(decoder.decode(await compiler.readFile('stdlib.json', signal)));
    return readStdlib(index, await compiler.readFile('nim.data', signal));
  }
  const zipped = new Blob([await compiler.readFile('stdlib.gz', signal)]).stream();
  const raw = await new Response(zipped.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  const bytes = new Uint8Array(raw);
  const header = bytes.indexOf(10);
  const sizes = JSON.parse(decoder.decode(bytes.subarray(0, header)));
  const files = new Map();
  let offset = header + 1;
  for (const [name, size] of Object.entries(sizes)) {
    if (name.startsWith('/nimony/lib/') && name.endsWith('.nim')) {
      files.set(name.slice('/nimony/lib/'.length), bytes.subarray(offset, offset + size));
    }
    offset += size;
  }
  if (!files.size) throw Error('This compiler has no bundled Nim sources.');
  return files;
}

function libraryBrowser(dialog, compilers, current, query) {
  const controls = document.createElement('div');
  controls.className = 'library-tools';
  controls.innerHTML = `<select aria-label="Library version"></select>
    <button>Load sources</button><span role="status"></span>`;
  const [version, load, status] = controls.children;
  const browser = document.createElement('div');
  browser.className = 'library-browser';
  dialog.append(controls, browser);
  for (const c of compilers) version.append(new Option(c.label, c.id, false, c.id === current.id));
  function reset() {
    browser.replaceChildren();
    browser.hidden = true;
    load.hidden = false;
    const compiler = compilers[version.selectedIndex];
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
      const files = await libraryFiles(compilers[version.selectedIndex], controller.signal);
      if (!dialog.open) return;
      load.hidden = true;
      browser.hidden = false;
      browser.innerHTML = `<div class="library-modules">
        <input type="search" aria-label="Filter modules" placeholder="Filter modules" spellcheck="false" autocomplete="off">
        <select size="12" aria-label="Library module"></select></div>
        <div class="library-view"><strong></strong><div></div></div>`;
      const [sidebar, content] = browser.children;
      const [filter, modules] = sidebar.children;
      const [title, source] = content.children;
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
        modules.value = found.find((path) => path.split('/').at(-1).toLowerCase() === exact) || found[0];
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
      status.textContent += ' · ' + error.message;
    } finally {
      version.disabled = load.disabled = false;
    }
  };
  dialog.showModal();
}
