import { raw, get, repositoryFiles, listingPin, readFile } from './package-files.js?v=1';
import { resourcePath, resourceKind } from './package-resources.js';

const key = name => name.toLowerCase().replace(/_/g, '');
const validPath = path => /^\w[\w.+-]*(?:\/\w[\w.+-]*)*$/.test(path);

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
  const list = field !== 'srcDir';
  const array = field === 'installExt';
  if (array && tokens[i]?.word === '@') i++;
  if (field === 'requires' && tokens[i]?.word === ':') i++;
  const close = array ? ']' : list && tokens[i]?.word === '(' ? ')' : null;
  const values = [];
  const unsupported = () => Error(`Unsupported Nimble ${field} expression. Use string literals only.`);
  if (array && tokens[i]?.word !== '[') throw unsupported();
  if (close) i++;
  while (!(array && tokens[i]?.word === ']')) {
    const value = tokens[i++]?.literal;
    if (value === undefined) throw unsupported();
    values.push(value);
    if (!list || tokens[i]?.word !== ',') break;
    i++;
    if (close && tokens[i]?.word === close) break; // trailing comma
  }
  if (close && tokens[i++]?.word !== close) throw unsupported();
  const next = tokens[i];
  if (next && !next.top && next.word !== ';') throw unsupported();
  return values;
}

// Read only literal, top-level declarations. A .nimble file is executable
// NimScript: never run it, its tasks, or custom commands.
function manifest(text) {
  const tokens = manifestTokens(text.replace(/\r\n?/g, '\n'));
  const requires = new Set();
  let dir, extensions;
  for (let i = 0; i < tokens.length; i++) {
    const { word, top } = tokens[i];
    if (!top) continue;
    if (/^src_?dir$/i.test(word) && tokens[i + 1]?.word === '=') {
      [dir] = literalValues(tokens, i + 2, 'srcDir');
    }
    if (/^install_?ext$/i.test(word) && tokens[i + 1]?.word === '=') {
      extensions = literalValues(tokens, i + 2, 'installExt').map(ext => ext.replace(/^\./, '').toLowerCase());
      if (extensions.some(ext => !/^[\w+-]+$/.test(ext))) throw Error('Invalid Nimble installExt.');
    }
    if (!/^requires$/i.test(word)) continue;
    for (const value of literalValues(tokens, i + 1, 'requires')) {
      for (const spec of value.split(',')) {
        const name = spec.trim().match(/^((?:https:\/\/github\.com\/[\w-]+\/)?\w[\w.-]*)(?=\s|[<>=#@~^!]|$)/)?.[1];
        if (!name) throw Error(`Unsupported Nimble requirement: ${spec}`);
        if (key(name) !== 'nim') requires.add(name);
      }
    }
  }
  return { dir, requires, extensions };
}

// Use a small set of common source/asset extensions by default. Explicit
// installExt entries can bring additional data, never build scripts to run.
const defaults = ['h', 'c', 'inc', 'ttf', 'otf', 'z', 'bin', 'dat', 'png', 'jpg', 'jpeg', 'svg', 'txt', 'json'];
const nimFile = path => /\.nim(?:ble)?$/.test(path);

async function sources({ repo, prefix = '', name }, signal, revision, ref) {
  if (!repo) throw Error('Only GitHub git repositories are supported.');
  const listing = await repositoryFiles(repo, signal, revision, ref);
  const skipped = [];
  function skip(path, reason) {
    if (skipped.length < 3) skipped.push(`Skipped ${path.slice(0, 100)}: ${reason}`);
    return false;
  }
  const entries = listing.entries.filter(({ path }) => typeof path === 'string' && path.startsWith(prefix));
  let paths = entries.filter(({ path }) => resourcePath(path));
  const read = file => readFile(listing, file, signal);
  let { sha } = listing;
  if (!sha) {
    // Check the entire listing before reading even the manifest: installExt
    // can name arbitrary resources. Legacy pins covered only .nim/.nimble;
    // never add files to those projects that their authors didn't pin.
    paths.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    sha = await listingPin(paths, listing.tag);
    if (revision && sha !== revision) {
      // Older pins excluded paths containing spaces or non-ASCII characters.
      paths = paths.filter(f => validPath(f.path));
      sha = await listingPin(paths, listing.tag);
    }
    if (revision && sha !== revision && revision.startsWith('cdn-')) {
      paths = paths.filter(f => nimFile(f.path));
      sha = await listingPin(paths);
    }
    if (revision && sha !== revision) throw Error('jsDelivr listing changed since this package was pinned.');
  }
  const manifests = paths.filter(f => f.path.endsWith('.nimble') && !f.path.slice(prefix.length).includes('/'));
  const spec = manifests.find(f => key(f.path) === key(`${prefix}${name}.nimble`)) || manifests[0];
  if (spec && spec.size > 128 * 1024) throw Error('Nimble file too large.');
  const { dir, requires, extensions } = manifest(spec ? await (await read(spec)).text() : '');
  const modules = paths.filter(f => f.path.endsWith('.nim'));
  const hasRoot = modules.some(f => key(f.path) === key(`${prefix}${name}.nim`));
  const useSrc = !hasRoot && modules.some(f => f.path.startsWith(prefix + 'src/'));
  if (dir?.startsWith('/')) throw Error('Unsupported srcDir.');
  const src = dir == null ? (useSrc ? 'src' : '') : dir.replace(/^\.(?:\/|$)/, '').replace(/\/$/, '');
  if (src && !resourcePath(src)) throw Error('Unsupported srcDir.');
  const root = prefix + (src ? src + '/' : '');
  const allowed = new Set(extensions ?? defaults);
  const inSource = path => path.startsWith(root) &&
    (src || !/^(?:tests?|examples?|docs?|benchmarks?|tools)\//i.test(path.slice(root.length)));
  const extension = path => path.match(/\.([\w+-]+)$/)?.[1]?.toLowerCase();
  const files = paths.filter(({ path }) => {
    if (!inSource(path)) return false;
    const kind = resourceKind(path);
    if (kind === 'module') return true;
    const ext = extension(path);
    if (!allowed.has(ext)) return false;
    return kind !== 'unsupported' || skip(path, ext === 'c' ? 'only lowercase .c is C' : 'unsupported extension');
  });
  if (paths.length !== entries.length) {
    for (const { path } of entries) {
      if (inSource(path) && allowed.has(extension(path)) && !resourcePath(path)) skip(path, 'unsupported path');
    }
  }
  if (!files.some(f => f.path.endsWith('.nim'))) throw Error('No Nim sources found.');
  return { sha, requires, files, root, read, skipped };
}

export const packageLimit = 128;
const fileLimit = 4096, byteLimit = 64 * 1024 * 1024;

export function checkLimits(graph) {
  let files = 0, bytes = 0;
  for (const pkg of graph.values()) {
    files += pkg.files.length;
    bytes += pkg.size;
  }
  if (graph.size > packageLimit) throw Error(`Package limit: ${graph.size} packages requested, maximum ${packageLimit}.`);
  if (files > fileLimit) throw Error(`Package file limit: ${files} files requested, maximum ${fileLimit}.`);
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw Error('Invalid package size.');
  if (bytes > byteLimit) throw Error(`Package size limit: ${(bytes / 1048576).toFixed(2)} MiB requested, maximum ${byteLimit / 1048576} MiB.`);
}

export function matchesRef(pkg, ref) {
  return !ref || pkg?.ref === ref || pkg?.sha === ref || pkg?.sha?.startsWith(`tag-${ref}:`);
}

// Only bare, literal HTTPS GitHub repositories can supplement the registry.
// A direct URL is never allowed to redirect a registered package name.
function dependency(index, request, external) {
  const repo = request.startsWith('https://') ? request.slice('https://github.com/'.length).replace(/\.git$/, '') : null;
  const name = repo ? repo.split('/')[1] : request;
  const target = index.get(key(name));
  if (!repo) {
    if (!target) throw Error(`Dependency not found in nim-lang/packages: ${name}`);
    return target;
  }
  if (!validPath(repo) || name.length > 128) throw Error(`Invalid GitHub dependency: ${request}`);
  if (target) {
    if (target.repo?.toLowerCase() !== repo.toLowerCase() || target.prefix) {
      throw Error(`GitHub dependency conflicts with registered package: ${name}`);
    }
    return target;
  }
  const previous = external.get(key(name));
  if (previous && previous.repo.toLowerCase() !== repo.toLowerCase()) throw Error(`Conflicting GitHub dependencies: ${name}`);
  if (!previous) external.set(key(name), { name, repo, external: true });
  return external.get(key(name));
}

// Resolve aliases only after an explicit registry request. Persist the registry
// spelling so an offline reload can find the cached graph without the index.
export function canonicalSelection(index, roots, locks) {
  const labels = new Map();
  function normalize(values, kind) {
    const result = new Map();
    for (const [name, value] of values) {
      const canonical = index.get(key(name))?.name || name;
      if (result.has(canonical) && result.get(canonical) !== value) {
        throw Error(`Conflicting package ${kind} for ${canonical}. Omit a conflicting request.`);
      }
      result.set(canonical, value);
      if (values === roots && name !== canonical) labels.set(canonical, name);
    }
    return result;
  }
  const names = normalize(roots, 'versions'), pins = normalize(locks, 'revisions');
  for (const [name, ref] of names) {
    const pin = pins.get(name);
    if (ref && (pin?.startsWith('cdn-') || (pin?.startsWith('tag-') && !pin.startsWith(`tag-${ref}:`)))) {
      throw Error(`Conflicting package version and CDN pin for ${name}.`);
    }
  }
  return { roots: names, locks: pins, labels };
}

export function mismatch(pkg, roots, locks) {
  return locks.has(pkg.name) ? locks.get(pkg.name) !== pkg.sha : !matchesRef(pkg, roots.get(pkg.name));
}

// Unresolved manifests may still refer to any of the original pins. Prune
// them only when we know the full closure, including all its aliases.
export function projectGraph(graph, roots, locks, registryLoaded) {
  const active = [];
  const needed = new Set(roots.keys());
  let complete = true;
  for (const name of needed) {
    const pkg = graph.get(name);
    if (pkg) active.push(pkg);
    if (!pkg || mismatch(pkg, roots, locks)) {
      complete = false;
      continue;
    }
    for (const child of pkg.dependencies) needed.add(child);
  }
  const pendingPins = !registryLoaded && roots.size && [...locks.keys()].some(name => !needed.has(name));
  const pins = new Map(complete && !pendingPins ? [] : locks);
  const overLimit = new Set([...pins.keys(), ...active.map(pkg => pkg.name)]).size > packageLimit;
  // An unknown versioned name may be an alias of a cached dependency.
  // Mount only explicit roots and verified pins until the user opens Packages.
  const unknownRef = !registryLoaded && ([...roots].some(([name, ref]) => ref && !graph.has(name)) ||
    [...locks.keys()].some(name => !graph.has(name)));
  const mounted = overLimit ? [] : active.filter(pkg => !mismatch(pkg, roots, locks) &&
    (!unknownRef || roots.has(pkg.name) || locks.has(pkg.name)));
  for (const pkg of mounted) if (pkg.sha) pins.set(pkg.name, pkg.sha);
  return { active, pins, mounted, overLimit };
}

// Read manifests and metadata for every dependency before fetching file bodies.
export async function resolvePackages(index, installed, item, signal, progress, roots, locks, approve) {
  const additions = new Map(), downloads = [];
  const pending = new Set([item]);
  const external = new Map();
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
      const { sha, requires, files, root, read, skipped } = await sources(dep, signal, revision, ref);
      const dependencies = [], unlisted = [];
      for (const request of requires) {
        const target = dependency(index, request, external);
        const cached = installed.get(target.name);
        if (cached && (cached.external || target.external) && cached.repo.toLowerCase() !== target.repo.toLowerCase()) {
          throw Error(`Remove the conflicting cached dependency first: ${target.name}`);
        }
        if (!cached && target.external && !pending.has(target)) unlisted.push(target.repo);
        dependencies.push(target.name);
        pending.add(target);
      }
      if (pending.size > packageLimit) throw Error(`Package limit: more than ${packageLimit} dependencies.`);
      if (unlisted.length && !approve?.(name, unlisted)) {
        throw Error('Unregistered GitHub dependencies were not approved.');
      }
      if (files.some(f => !Number.isSafeInteger(f.size) || f.size < 0)) throw Error('Invalid package file size.');
      const size = files.reduce((total, f) => total + f.size, 0);
      // A pinned tree resolves directly. Its accompanying tag was never verified.
      const resolved = revision ? undefined : ref;
      const pkg = { name, repo, external: dep.external, ref: resolved, sha, size, files, dependencies, skipped };
      additions.set(name, pkg);
      downloads.push({ pkg, root, read });
    } catch (error) {
      throw Error(`${name}: ${error.message}`);
    }
  }
  return { additions, downloads };
}

export async function download(downloads, progress) {
  for (const { pkg, root, read } of downloads) {
    const { name, files } = pkg;
    const queue = files.values(), downloaded = [];
    progress(`${name} · 0 / ${files.length} files`);
    async function fetchFiles() {
      for (const file of queue) {
        const data = await read(file);
        downloaded.push({ path: file.path.slice(root.length), data });
        progress(`${name} · ${downloaded.length} / ${files.length} files`);
      }
    }
    try { await Promise.all(Array.from({ length: 4 }, fetchFiles)); }
    catch (error) { throw Error(`${name}: ${error.message}`); }
    pkg.files = downloaded;
  }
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
    const requested = additions.get(key);
    if (requested && (requested.external || pkg.external) && requested.repo.toLowerCase() !== pkg.repo.toLowerCase()) {
      throw Error(`${key} changed repositories in another tab. Retry the download.`);
    }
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
