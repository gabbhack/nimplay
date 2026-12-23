// The index contains repository URLs, not archives. GitHub's archive endpoint
// doesn't allow cross-origin fetches. Its Git Trees API and raw files do.
const raw = 'https://raw.githubusercontent.com';
const key = name => name.toLowerCase().replace(/_/g, '');
const validPath = path => /^\w[\w.+-]*(?:\/\w[\w.+-]*)*$/.test(path);

async function get(url, signal) {
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) {
    const error = Error(`HTTP ${response.status}: ${url}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

function repository({ url, method, subdir }) {
  if (typeof url !== 'string') return;
  const match = url.match(/^https:\/\/(?:www\.)?github\.com\/([\w-]+\/[\w.-]+)\/?(?:\?subdir=([\w./-]+))?$/i);
  if (!match || method !== 'git') return;
  const repo = match[1].replace(/\.git$/i, '');
  const dir = subdir || match[2] || '';
  if (!validPath(repo) || (dir && !validPath(dir))) return;
  return { repo, prefix: dir ? dir + '/' : '' };
}

export async function registry(signal) {
  const response = await get(`${raw}/nim-lang/packages/master/packages.json`, signal);
  const list = await response.json();
  const entries = new Map(), aliases = [];
  for (const item of list) {
    if (typeof item?.name !== 'string' || !/^\w[\w.-]*$/.test(item.name)) continue;
    if (typeof item.alias === 'string') aliases.push(item);
    else {
      const { name, description = '', tags = [] } = item;
      const search = [name, description, tags].join(' ').toLowerCase();
      entries.set(key(name), { name, description, search, ...repository(item) });
    }
  }
  for (const { name, alias } of aliases) {
    const target = entries.get(key(alias));
    if (!target) continue;
    target.search += ' ' + name.toLowerCase();
    entries.set(key(name), target);
  }
  if (!entries.size) throw Error('Empty package registry.');
  return entries;
}

// Keep quoted text as one token: a multiline description may itself contain
// examples of srcDir or requires. Nim block comments can nest, including docs.
function manifestTokens(text) {
  const tokens = [];
  // Sticky matching keeps the cursor at the first unread character. Consume
  // each quoted literal, character and backtick identifier before punctuation.
  const lex = /\s+|##?\[|#[^\n]*|r?"""|r"(?:""|[^"\n])*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|`[^`\n]*`|\w+|./iy;
  let depth = 0, match, head = '';
  while ((match = lex.exec(text))) {
    const word = match[0];
    if (word === '#[' || word === '##[') {
      const marker = word === '#[' ? /#\[|\]#/g : /##\[|\]##/g;
      marker.lastIndex = lex.lastIndex;
      let nesting = 1;
      while (nesting) {
        const next = marker.exec(text);
        if (!next) throw Error('Unclosed Nimble comment.');
        nesting += next[0][0] === '#' ? 1 : -1;
      }
      lex.lastIndex = marker.lastIndex;
      continue;
    }
    if (word[0] === '#' || /\s/.test(word[0])) continue;
    // A semicolon continues at the enclosing statement's indentation. A
    // block (including an inline task or conditional) owns its own semicolons.
    const columnZero = match.index === 0 || text[match.index - 1] === '\n';
    const previous = tokens.at(-1)?.word;
    const inStatement = depth === 0 && head !== '';
    const top = (depth === 0 && columnZero) || (inStatement && previous === ';');
    // Track the initializer's head too: in `let f = proc() = ...` the
    // second '=' opens a body. In `let f: proc() = other` it does not.
    if (top || (inStatement && previous === '=')) head = word;
    if (depth === 0 && word === ':' && !/^(let|var|const)$/.test(head)) head = '';
    if (depth === 0 && word === '=' && /^(proc|func|method|iterator|converter|macro|template)$/.test(head)) {
      head = '';
    }
    let literal;
    if (/^r?"""$/i.test(word)) {
      const end = /"""(?!")/g;
      end.lastIndex = lex.lastIndex;
      const close = end.exec(text);
      if (!close) throw Error('Unclosed Nimble string.');
      literal = text.slice(lex.lastIndex, close.index).replace(/^[ \t]*\n/, '');
      lex.lastIndex = end.lastIndex;
    } else if (word.startsWith('"')) literal = word.slice(1, -1);
    else if (/^r"/i.test(word)) literal = word.slice(2, -1).replaceAll('""', '"');
    tokens.push({ word, literal, top });
    if ('([{'.includes(word)) depth++;
    if (')]}'.includes(word)) depth--;
  }
  return tokens;
}

// A literal prefix is not a value: e.g. "bump" & suffix may name a
// different repository. Require a complete assignment or argument list.
function literalValues(tokens, i, field) {
  const list = field === 'requires';
  const parens = list && tokens[i]?.word === '(';
  if (parens) i++;
  const values = [];
  const unsupported = () => Error(`Unsupported Nimble ${field} expression. Use string literals only.`);
  while (true) {
    const value = tokens[i++]?.literal;
    if (value === undefined) throw unsupported();
    values.push(value);
    if (!list || tokens[i]?.word !== ',') break;
    i++;
    if (parens && tokens[i]?.word === ')') break; // trailing comma
  }
  if (parens && tokens[i++]?.word !== ')') throw unsupported();
  const next = tokens[i];
  if (next && !next.top && next.word !== ';') throw unsupported();
  return values;
}

// Read only literal, top-level declarations. A .nimble file is executable
// NimScript: never run it, its tasks, or URLs supplied as dependencies.
function manifest(text) {
  const tokens = manifestTokens(text.replace(/\r\n?/g, '\n'));
  const requires = new Set();
  let dir;
  for (let i = 0; i < tokens.length; i++) {
    const { word, top } = tokens[i];
    if (!top) continue;
    if (/^src_?dir$/i.test(word) && tokens[i + 1]?.word === '=') {
      [dir] = literalValues(tokens, i + 2, 'srcDir');
    }
    if (!/^requires$/i.test(word)) continue;
    for (const value of literalValues(tokens, i + 1, 'requires')) {
      for (const spec of value.split(',')) {
        const name = spec.trim().match(/^(\w[\w.-]*)(?=\s|[<>=#@~^!]|$)/)?.[1];
        if (!name) throw Error(`Unsupported Nimble requirement: ${spec}`);
        if (key(name) !== 'nim') requires.add(name);
      }
    }
  }
  return { dir, requires };
}

async function cdnFiles(repo, signal) {
  if (!crypto.subtle) throw Error('jsDelivr verification requires HTTPS or localhost.');
  const cdn = await get(`https://data.jsdelivr.com/v1/packages/gh/${repo}@HEAD?structure=flat`, signal);
  const { files } = await cdn.json();
  return {
    base: `https://cdn.jsdelivr.net/gh/${repo}@HEAD`,
    entries: files.filter(f => /\.nim(?:ble)?$/.test(f.name))
      .map(f => ({ path: f.name.slice(1), size: f.size, hash: f.hash })),
  };
}

async function repositoryFiles(repo, signal, revision, ref) {
  if (ref && revision?.startsWith('cdn-')) throw Error('A Git ref cannot use a jsDelivr pin.');
  if (revision?.startsWith('cdn-')) return cdnFiles(repo, signal);
  let response;
  try {
    response = await get(`https://api.github.com/repos/${repo}/git/trees/${revision || ref || 'HEAD'}?recursive=1`, signal);
  } catch (error) {
    // A Git ref or tree pin must never fall back to the current CDN listing.
    if (revision || ref || (error.status !== 403 && error.status !== 429)) throw error;
    return cdnFiles(repo, signal);
  }
  // Pin all raw requests, including the manifest, to the same Git tree.
  const { tree, sha, truncated } = await response.json();
  if (truncated || !Array.isArray(tree) || !/^[a-f0-9]{40}$/.test(sha)) throw Error('Incomplete Git tree.');
  if (revision && sha !== revision) throw Error('GitHub returned a different revision.');
  return {
    base: `${raw}/${repo}/${sha}`, sha,
    entries: tree.filter(f => f.type === 'blob' && f.mode !== '120000'),
  };
}

async function sources({ repo, prefix, name }, signal, revision, ref) {
  if (!repo) throw Error('Only GitHub git repositories are supported.');
  const { entries, base, sha: tree } = await repositoryFiles(repo, signal, revision, ref);
  const paths = entries.filter(f => f.path.startsWith(prefix) && validPath(f.path));
  let sha = tree;
  if (!tree) {
    // Keep manifest choice and the digest independent of the CDN's listing order.
    paths.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const listing = JSON.stringify(paths.map(f => [f.path, f.hash]));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(listing));
    sha = 'cdn-' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (revision && sha !== revision) throw Error('jsDelivr listing changed since this package was pinned.');
  }
  async function read(file) {
    const response = await get(`${base}/${file.path}`, signal);
    const data = await response.blob();
    if (data.size !== file.size) throw Error(`Incomplete download: ${file.path}`);
    if (!tree) {
      const digest = await crypto.subtle.digest('SHA-256', await data.arrayBuffer());
      const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
      if (hash !== file.hash) throw Error(`Checksum mismatch: ${file.path}`);
    }
    return data;
  }
  const manifests = paths.filter(f => f.path.endsWith('.nimble') && !f.path.slice(prefix.length).includes('/'));
  const spec = manifests.find(f => key(f.path) === key(`${prefix}${name}.nimble`)) || manifests[0];
  if (spec && spec.size > 128 * 1024) throw Error('Nimble file too large.');
  const { dir, requires } = manifest(spec ? await (await read(spec)).text() : '');
  const modules = paths.filter(f => f.path.endsWith('.nim'));
  const hasRoot = modules.some(f => key(f.path) === key(`${prefix}${name}.nim`));
  const useSrc = !hasRoot && modules.some(f => f.path.startsWith(prefix + 'src/'));
  if (dir?.startsWith('/')) throw Error('Unsupported srcDir.');
  const src = dir == null ? (useSrc ? 'src' : '') : dir.replace(/^\.(?:\/|$)/, '').replace(/\/$/, '');
  if (src && !validPath(src)) throw Error('Unsupported srcDir.');
  const root = prefix + (src ? src + '/' : '');
  const files = modules.filter(f => f.path.startsWith(root) &&
    (src || !/^(?:tests?|examples?|docs?|benchmarks?|tools)\//i.test(f.path.slice(root.length))));
  if (!files.length) throw Error('No Nim sources found.');
  return { sha, requires, files, root, read };
}

export function checkLimits(graph) {
  let files = 0, bytes = 0;
  for (const pkg of graph.values()) {
    files += pkg.files.length;
    bytes += pkg.size;
  }
  if (graph.size > 32 || files > 512 || !Number.isSafeInteger(bytes) || bytes > 8 * 1024 * 1024) {
    throw Error('Package limit: 32 packages, 512 files or 8 MiB total.');
  }
}

export function matchesRef(pkg, ref) {
  return !ref || pkg?.ref === ref || pkg?.sha === ref;
}

// Only return the new downloads, never a stale copy of the entire cache.
export async function download(index, installed, item, signal, progress, roots, locks) {
  const additions = new Map();
  const pending = new Set([item]);
  for (const dep of pending) {
    const { name, repo } = dep;
    const ref = roots.get(name), revision = locks.get(name);
    // Only the package whose button was clicked may replace a cached copy.
    if (dep !== item && installed.has(name)) {
      if (!revision && !matchesRef(installed.get(name), ref)) throw Error(`Replace ${name} with ${ref} first.`);
      continue;
    }
    try {
      progress(`Reading ${name}…`);
      const { sha, requires, files, root, read } = await sources(dep, signal, revision, ref);
      const dependencies = [];
      for (const request of requires) {
        const target = index.get(key(request));
        if (!target) throw Error(`Dependency not found in nim-lang/packages: ${request}`);
        dependencies.push(target.name);
        pending.add(target);
      }
      const size = files.reduce((total, f) => total + f.size, 0);
      const downloaded = [];
      // A pinned tree resolves directly. Its accompanying tag was never verified.
      additions.set(name, { name, repo, ref: revision ? undefined : ref, sha, size, files, dependencies });
      checkLimits(additions);
      const queue = files.values();
      let done = 0;
      progress(`${name} · 0 / ${files.length} files`);
      async function fetchFiles() {
        for (const file of queue) {
          const data = await read(file);
          downloaded.push({ path: file.path.slice(root.length), data });
          progress(`${name} · ${++done} / ${files.length} files`);
        }
      }
      await Promise.all(Array.from({ length: 4 }, fetchFiles));
      additions.get(name).files = downloaded;
    } catch (error) {
      throw Error(`${name}: ${error.message}`);
    }
  }
  return additions;
}

// Resolve ownership against the graph at commit time. A concurrent download
// may have installed a different tree (and therefore different dependencies).
export function install(installed, name, additions, replace, roots, locks) {
  const next = new Map(installed);
  const needed = new Set([name]);
  for (const key of needed) {
    const existing = installed.get(key);
    const pkg = replace && key === name ? additions.get(key) : existing || additions.get(key);
    if (!pkg) throw Error(`${key} was removed in another tab. Retry the download.`);
    if (!locks.has(key) && !matchesRef(pkg, roots.get(key))) throw Error(`Replace ${key} with ${roots.get(key)} first.`);
    next.set(key, { ...pkg, direct: (key === name && (!replace || roots.has(key))) || !!existing?.direct });
    for (const dep of pkg.dependencies) needed.add(dep);
  }
  // The new revision may no longer require some of the old dependencies.
  return replace ? remove(next, null, roots) : next;
}

export function remove(installed, name, roots) {
  const next = new Map();
  function keep(pkg) {
    if (next.has(pkg.name)) return;
    next.set(pkg.name, pkg);
    for (const child of pkg.dependencies) keep(installed.get(child));
  }
  for (const pkg of installed.values()) {
    if (pkg.name !== name && pkg.direct) keep(pkg);
  }
  // A shared project may select a dependency that just lost its last owner.
  // Persist these roots so another tab cannot collect them. Determine the full
  // set before visiting their dependencies: selected roots can depend on each other.
  const retained = [...roots.keys()].filter(key => key !== name && installed.has(key) && !next.has(key));
  for (const key of retained) {
    const pkg = installed.get(key);
    keep(pkg);
    next.set(key, { ...pkg, direct: true });
  }
  if (next.has(name)) next.set(name, { ...next.get(name), direct: false });
  return next;
}
