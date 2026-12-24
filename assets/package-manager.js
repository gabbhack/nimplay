import { packageRef } from './package-files.js?v=1';
import { registry, download, install, remove, checkLimits, matchesRef, packageLimit } from './packages.js?v=9';

const $ = selector => document.querySelector(selector);
const button = $('#packages');
const dialog = $('#package-manager');
const search = $('#package-search');
const status = $('#package-status');
const transfer = $('#package-transfer');
const list = $('#package-list');
let stored = new Map(), temporary = new Map(), installed = new Map();
let index, loading, request, error, db, changed, retryRemoval;
const entries = new Map();
let roots = new Map(), locks = new Map(), overLimit = false;
export { packageLimit };
const limitMessage = `More than ${packageLimit} packages including unresolved pins. Omit a package to use this selection.`;

// Store one complete graph, including binary source blobs, in one transaction.
// A private window or a full disk must not prevent use in the current tab.
function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function initPackages(onChange) {
  changed = onChange;
  try {
    const request = indexedDB.open('nimplay-packages', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sources');
    db = await result(request);
    stored = installed = await result(db.transaction('sources').objectStore('sources').get('installed')) || new Map();
  } catch { db = null; }
  button.disabled = false;
}

function validPin(sha) {
  if (typeof sha !== 'string') return false;
  if (/^(?:[a-f0-9]{40}|cdn-[a-f0-9]{64})$/.test(sha)) return true;
  const tag = sha.match(/^tag-([^:]{1,128}):[a-f0-9]{64}$/)?.[1];
  return tag && packageRef.test(tag) && !/^[a-f0-9]{40}$/.test(tag);
}

export function validateLocks(locks) {
  if (!locks || Object.getPrototypeOf(locks) !== Object.prototype || Object.keys(locks).length > packageLimit ||
      Object.entries(locks).some(([name, sha]) => !/^\w[\w.-]{0,127}$/.test(name) ||
        !validPin(sha))) {
    throw Error('Invalid package revisions.');
  }
  return locks;
}

// Opening a link must never fetch, replace or delete package sources.
export function selectPackages(specs, revisions = {}) {
  locks = new Map(Object.entries(validateLocks(revisions)));
  request?.abort();
  dialog.close();
  error = '';
  search.value = '';
  roots = new Map(specs?.map(spec => spec.split('@')) ??
    [...installed.values()].filter(pkg => pkg.direct).map(pkg => [pkg.name, pkg.ref]));
  return updateCount();
}

const label = (name, ref) => ref ? `${name}@${ref}` : name;
export function packageNames() { return [...roots].map(([name, ref]) => label(name, ref)); }
export function packageLocks() {
  const resolved = packageSnapshot().filter(pkg => pkg.sha).map(pkg => [pkg.name, pkg.sha]);
  return Object.fromEntries([...resolved, ...locks]);
}
function mismatch(pkg) {
  return locks.has(pkg.name) ? locks.get(pkg.name) !== pkg.sha : !matchesRef(pkg, roots.get(pkg.name));
}

function selectedPackages(selection = roots, graph = installed) {
  const packages = [];
  const needed = new Set(selection.keys());
  for (const name of needed) {
    const pkg = graph.get(name);
    if (!pkg) continue;
    packages.push(pkg);
    if (mismatch(pkg)) continue; // Its dependencies may belong to a different revision.
    for (const child of pkg.dependencies) needed.add(child);
  }
  return packages;
}

function exceedsLimit(active) {
  return new Set([...locks.keys(), ...active.map(pkg => pkg.name)]).size > packageLimit;
}

export function packageSnapshot() {
  // A recipient can have cached dependencies the sender did not have.
  // Keep the original pins and withhold the graph until the user narrows it.
  return overLimit ? [] : selectedPackages().filter(pkg => !mismatch(pkg));
}

function updateCount() {
  const badge = button.querySelector('span');
  const absent = [...roots.keys()].filter(name => !installed.has(name) ||
    (!locks.has(name) && !matchesRef(installed.get(name), roots.get(name))));
  const active = selectedPackages();
  // Keep the link's transitive pins until all manifests are known. Once
  // resolved, share only the current closure, never the rest of the cache.
  if (!absent.length && !active.some(mismatch)) {
    for (const name of locks.keys()) if (!active.some(pkg => pkg.name === name)) locks.delete(name);
  }
  overLimit = exceedsLimit(active);
  const conflicts = [...installed.values()].filter(pkg => locks.has(pkg.name) && mismatch(pkg)).map(pkg => pkg.name);
  badge.hidden = !roots.size;
  badge.textContent = overLimit ? 'Over limit' : conflicts.length ? `${conflicts.length} mismatch${conflicts.length > 1 ? 'es' : ''}` :
    absent.length ? `${absent.length} missing` : active.length || '';
  button.title = overLimit ? limitMessage : [conflicts.length && `Revision mismatch: ${conflicts.join(', ')}`,
    absent.length && `Not downloaded: ${absent.map(name => label(name, roots.get(name))).join(', ')}`].filter(Boolean).join('\n') || 'Manage Nim packages';
  return absent.length + conflicts.length;
}

function publish(graph, local) {
  stored = graph;
  temporary = local;
  installed = new Map([...temporary, ...stored]);
}

// IndexedDB serializes read-write transactions on the same object store.
// Read and mutate in one transaction, without waiting for network I/O. Only
// storage failures return null; graph conflicts must never trigger fallback.
function commit(mutate) {
  if (!db) return null;
  return new Promise((resolve, reject) => {
    let next;
    try {
      const tx = db.transaction('sources', 'readwrite');
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => resolve(null);
      const store = tx.objectStore('sources');
      const read = store.get('installed');
      read.onsuccess = () => {
        const latest = read.result || new Map();
        try { next = mutate(latest); }
        catch (e) {
          // A dependency may have disappeared during the download. Retry
          // against the actual cache instead of skipping that dependency again.
          publish(latest, temporary);
          updateCount();
          changed();
          reject(e);
          return;
        }
        try { store.put(next, 'installed'); }
        catch { tx.abort(); }
      };
    } catch { resolve(null); }
  });
}

async function save(name, additions, replace) {
  const selected = roots, revisions = locks; // Navigation can replace the project during commit.
  const removing = !additions;
  const previous = installed.get(name);
  const local = removing ? remove(temporary, name, selected) : temporary;
  if (removing && !stored.has(name)) return publish(stored, local);

  // An install relying on tab-only sources must also stay in this tab.
  // Never persist dangling references or silently copy temporary sources to disk.
  const tabOnly = (replace && !stored.has(name)) || (additions && [...additions.values()].some(pkg =>
    pkg.dependencies.some(dep => temporary.has(dep) && !stored.has(dep))));
  const next = !tabOnly && await commit(latest => {
    const current = latest.get(name);
    if ((replace || removing) && (!current || current.ref !== previous.ref || current.sha !== previous.sha)) {
      throw Error(`${name} changed in another tab. Check the installed revision.`);
    }
    const graph = removing ? remove(latest, name, selected) : install(latest, name, additions, replace, selected, revisions);
    checkLimits(new Map([...local, ...graph]));
    return graph;
  });
  if (next) {
    publish(next, local);
  } else if (removing) {
    retryRemoval = name;
    throw Error(`Could not remove ${name} from storage. Retry removal.`);
  } else {
    if (replace && stored.has(name)) throw Error(`Could not replace ${name} in storage. Retry replacement.`);
    const fallback = install(temporary, name, new Map([...installed, ...additions]), replace, selected, revisions);
    checkLimits(new Map([...fallback, ...stored]));
    publish(stored, fallback);
  }
}

// A shared project can have unresolved pins outside the installation cache.
// Check the next selection before publishing it so the draft can be reopened.
function checkSelection(name, additions) {
  const next = new Set([...roots.keys(), name]);
  const graph = additions ? new Map([...installed, ...additions]) : installed;
  const active = selectedPackages(next, graph);
  if ([...next].every(key => graph.has(key)) && !active.some(mismatch)) return;
  if (exceedsLimit(active)) {
    throw Error(`Package limit: ${packageLimit} packages including unresolved pins.`);
  }
}

async function change(item, replace) {
  if (request) return;
  const { name } = item;
  const cached = installed.get(name);
  request = new AbortController();
  const { signal } = request;
  error = '';
  render();
  try {
    if (roots.has(name) && cached && !replace) {
      await save(name);
      retryRemoval = null;
      if (!signal.aborted) roots.delete(name);
    } else {
      if (!replace && !roots.has(name) && roots.size >= packageLimit) throw Error(`Package limit: ${packageLimit} packages.`);
      if (!cached || replace) {
        transfer.hidden = false;
        transfer.querySelector('button').onclick = () => request.abort();
        const additions = await download(index, installed, item, signal, text => {
          if (!signal.aborted) transfer.querySelector('span').textContent = text;
        }, roots, locks, (parent, repos) => confirm(
          `${parent} requires GitHub repositories outside nim-lang/packages. Download these and their dependencies?\n\n${repos.join('\n')}`));
        signal.throwIfAborted();
        transfer.hidden = true;
        checkSelection(name, additions);
        await save(name, additions, replace);
      } else checkSelection(name);
      if (!signal.aborted && !replace && !roots.has(name)) roots.set(name, installed.get(name).ref);
    }
    updateCount();
    if (!signal.aborted) changed();
  } catch (e) {
    if (!signal.aborted) error = e.message;
  } finally {
    request.abort();
    request = null;
    transfer.hidden = true;
    render();
  }
}

function revisionLabel(sha) {
  if (!sha) return 'jsDelivr'; // Older cached CDN downloads have no pin.
  if (sha.startsWith('tag-')) return `jsDelivr ${sha.slice(4, sha.indexOf(':') + 8)}`;
  return sha.startsWith('cdn-') ? 'jsDelivr ' + sha.slice(4, 11) : sha.slice(0, 7);
}

function row(item, active) {
  const { name } = item;
  const pkg = installed.get(name);
  const used = active.includes(pkg);
  const replace = pkg && mismatch(pkg);
  const source = replace && !pkg.external ? entries.get(name) : item;
  const repo = source?.repo;
  const el = $('#package-row').content.firstElementChild.cloneNode(true);
  el.querySelector('strong').textContent = label(name, roots.get(name) || pkg?.ref);
  const info = el.querySelector('span');
  const action = el.querySelector('button');
  const link = el.querySelector('a');
  if (repo) {
    link.href = `https://github.com/${repo}`;
    link.textContent = repo + ' ↗';
  } else link.hidden = true;
  const required = used && !roots.has(name);
  if (pkg) {
    const parents = active.filter(p => p.dependencies.includes(name)).map(p => p.name);
    const via = parents.length ? ` · Required by ${parents.join(', ')}` : '';
    info.textContent = `${stored.has(name) ? 'Installed' : 'This tab only'} · ${Math.ceil(pkg.size / 1024)} KiB · ${revisionLabel(pkg.sha)}${via}`;
    if (replace) {
      info.prepend('Revision mismatch · ' + (pkg.ref ? pkg.ref + ' · ' : ''));
      action.textContent = 'Replace';
    } else action.textContent = required ? 'Required' : !used ? 'Use' : retryRemoval === name ? 'Retry removal' : 'Remove';
  } else {
    info.textContent = item.description || '';
    action.textContent = repo ? 'Download' : 'Unsupported';
    if (roots.has(name)) info.prepend('From shared link · ');
  }
  if (!pkg || replace || overLimit) {
    const sha = locks.get(name);
    if (sha) {
      info.append(` · Pinned ${revisionLabel(sha)}`);
      action.title = `${action.textContent} ${name} at ${sha}`;
    }
    if (roots.has(name)) {
      const skip = document.createElement('button');
      skip.textContent = 'Omit';
      skip.disabled = !!request;
      skip.onclick = () => { roots.delete(name); updateCount(); changed(); render(); };
      el.append(skip);
    }
  }
  // Unregistered dependencies may be restored through their parent, never
  // selected as standalone registry packages in a share link.
  action.hidden = (overLimit && roots.has(name)) || (pkg?.external && !used && !replace);
  action.disabled = overLimit || !!request || !repo || (required && !replace);
  action.onclick = () => change(source, replace);
  return el;
}

function render() {
  const query = search.value.trim().toLowerCase();
  const matches = item => !query || (entries.get(item.name)?.search || item.name.toLowerCase()).includes(query);
  const active = selectedPackages();
  const requested = [...roots.keys()].filter(name => !installed.has(name))
    .map(name => entries.get(name) || { name, description: loading ? 'Loading…' : 'Not found' });
  const available = [...entries.values()].filter(item => !installed.has(item.name) && !roots.has(item.name) && matches(item));
  if (query) {
    const rank = ({ name }) => name.toLowerCase() === query ? 0 : name.toLowerCase().startsWith(query) ? 1 : 2;
    available.sort((a, b) => rank(a) - rank(b));
  }
  const pinned = [...requested, ...installed.values()].filter(matches);
  list.replaceChildren(...[...pinned, ...available.slice(0, 20)].map(item => row(item, active)));
  status.classList.toggle('failed', overLimit || !!error);
  status.textContent = overLimit ? limitMessage : error || (loading ? 'Loading nim-lang/packages…' : !list.childElementCount ? 'No matching packages.' :
    `${installed.size} installed · ${available.length > 20 ? 'Showing first 20 of ' : ''}${available.length} available`);
  if (!index && !loading) {
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.onclick = load;
    status.append(retry);
  }
}

async function load() {
  if (index || loading) return render();
  loading = true;
  error = '';
  render();
  try {
    index = await registry(AbortSignal.timeout(30000));
    for (const item of index.values()) entries.set(item.name, item);
  } catch (e) {
    error = `Package registry unavailable: ${e.message}`;
  } finally {
    loading = false;
    render();
  }
}

button.onclick = () => {
  dialog.showModal();
  search.select();
  load();
};
$('#close-packages').onclick = () => dialog.close();
search.oninput = () => {
  if (index) error = '';
  list.scrollTop = 0;
  render();
};
