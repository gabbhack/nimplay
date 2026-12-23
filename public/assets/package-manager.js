import { registry, download, install, remove, checkLimits, matchesRef } from './packages.js?v=7';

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
let roots = new Map();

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

// A link selects registry packages and optional refs. Never fetch, install or
// delete anything just because a link was opened. Don't share the whole cache.
export function selectPackages(packages) {
  request?.abort();
  dialog.close();
  error = '';
  search.value = '';
  roots = packages ?? new Map([...installed.values()].filter(pkg => pkg.direct).map(pkg => [pkg.name, pkg.ref]));
  updateCount();
  return missing().length;
}

const label = (name, ref) => ref ? `${name}@${ref}` : name;
export function packageNames() { return [...roots].map(([name, ref]) => label(name, ref)); }
function selectedPackage(name) {
  const pkg = installed.get(name);
  if (matchesRef(pkg, roots.get(name))) return pkg;
}
function missing() { return [...roots.keys()].filter(name => !selectedPackage(name)); }

export function packageSnapshot() {
  const packages = [];
  const needed = new Set(roots.keys());
  for (const name of needed) {
    const pkg = selectedPackage(name);
    if (!pkg) continue;
    packages.push(pkg);
    for (const child of pkg.dependencies) needed.add(child);
  }
  return packages;
}

function updateCount() {
  const badge = button.querySelector('span');
  const absent = missing();
  badge.hidden = !roots.size;
  badge.textContent = absent.length ? `${absent.length} missing` : packageSnapshot().length || '';
  button.title = absent.length ?
    `Not downloaded: ${absent.map(name => label(name, roots.get(name))).join(', ')}` : 'Manage Nim packages';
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

async function save(name, additions) {
  const selected = roots; // Navigation can replace the project during commit.
  const removing = !additions;
  const previous = installed.get(name);
  const local = removing ? remove(temporary, name, selected) : temporary;
  if (removing && !stored.has(name)) return publish(stored, local);

  // An install relying on tab-only sources must also stay in this tab.
  // Never persist dangling references or silently copy temporary sources to disk.
  const isTemporary = key => temporary.has(key) && !stored.has(key);
  const tabOnly = additions && (isTemporary(name) || [...additions.values()].some(pkg =>
    pkg.dependencies.some(isTemporary)));
  const next = !tabOnly && await commit(latest => {
    const current = latest.get(name);
    if (removing && current && (current.ref !== previous.ref || current.sha !== previous.sha)) {
      throw Error(`${name} changed in another tab. Review the installed version.`);
    }
    const graph = removing ? remove(latest, name, selected) : install(latest, name, additions, selected, previous);
    checkLimits(new Map([...local, ...graph]));
    return graph;
  });
  if (next) {
    publish(next, local);
  } else if (removing) {
    retryRemoval = name;
    throw Error(`Could not remove ${name} from storage. Retry removal.`);
  } else {
    if (stored.has(name)) throw Error(`Could not replace ${name} in storage. Retry the download.`);
    const fallback = install(temporary, name, new Map([...installed, ...additions]), selected, previous);
    checkLimits(new Map([...fallback, ...stored]));
    publish(stored, fallback);
  }
}

async function change(item) {
  if (request) return;
  const { name } = item;
  const cached = selectedPackage(name);
  request = new AbortController();
  const { signal } = request;
  error = '';
  render();
  try {
    if (roots.has(name) && cached) {
      await save(name);
      retryRemoval = null;
      if (!signal.aborted) roots.delete(name);
    } else {
      if (!roots.has(name) && roots.size >= 32) throw Error('Package limit: 32 packages.');
      if (!cached) {
        transfer.hidden = false;
        transfer.querySelector('button').onclick = () => request.abort();
        const additions = await download(index, installed, roots, item, signal, text => {
          if (!signal.aborted) transfer.querySelector('span').textContent = text;
        });
        signal.throwIfAborted();
        transfer.hidden = true;
        await save(name, additions);
      }
      if (!signal.aborted && !roots.has(name)) roots.set(name, installed.get(name).ref);
    }
    if (!signal.aborted) changed();
  } catch (e) {
    if (!signal.aborted) error = e.message;
  } finally {
    request.abort();
    request = null;
    transfer.hidden = true;
    updateCount();
    render();
  }
}

function row(item, active) {
  const { name, repo } = item;
  const el = $('#package-row').content.firstElementChild.cloneNode(true);
  const pkg = selectedPackage(name);
  el.querySelector('strong').textContent = label(name, roots.get(name) || pkg?.ref);
  const info = el.querySelector('span');
  const action = el.querySelector('button');
  const link = el.querySelector('a');
  if (repo) {
    link.href = `https://github.com/${repo}`;
    link.textContent = repo + ' ↗';
  } else link.hidden = true;
  const used = active.includes(pkg);
  const required = used && !roots.has(name);
  if (pkg) {
    const parents = active.filter(p => p.dependencies.includes(name)).map(p => p.name);
    const via = parents.length ? ` · Required by ${parents.join(', ')}` : '';
    info.textContent = `${stored.has(name) ? 'Installed' : 'This tab only'} · ${Math.ceil(pkg.size / 1024)} KiB · ${pkg.sha?.slice(0, 7) || 'jsDelivr'}${via}`;
    action.textContent = required ? 'Required' : !used ? 'Use' : retryRemoval === name ? 'Retry removal' : 'Remove';
  } else {
    info.textContent = item.description || '';
    action.textContent = repo ? 'Download' : 'Unsupported';
    const previous = installed.get(name);
    if (previous && repo) {
      info.textContent = `Installed: ${previous.ref || previous.sha?.slice(0, 7) || 'default branch'}`;
      action.textContent = 'Replace';
    }
    if (roots.has(name)) {
      info.prepend('From shared link · ');
      const skip = document.createElement('button');
      skip.textContent = 'Omit';
      skip.disabled = !!request;
      skip.onclick = () => { roots.delete(name); changed(); updateCount(); render(); };
      el.append(skip);
    }
  }
  action.disabled = !!request || !repo || required;
  action.onclick = () => change(item);
  return el;
}

function render() {
  const query = search.value.trim().toLowerCase();
  const matches = item => !query || (entries.get(item.name)?.search || item.name.toLowerCase()).includes(query);
  const active = packageSnapshot();
  const requested = missing().map(name => entries.get(name) || { name, description: loading ? 'Loading…' : 'Not found' });
  const available = [...entries.values()].filter(item => !installed.has(item.name) && !roots.has(item.name) && matches(item));
  if (query) {
    const rank = ({ name }) => name.toLowerCase() === query ? 0 : name.toLowerCase().startsWith(query) ? 1 : 2;
    available.sort((a, b) => rank(a) - rank(b));
  }
  const cached = [...installed.values()].filter(pkg => selectedPackage(pkg.name));
  const pinned = [...requested, ...cached].filter(matches);
  list.replaceChildren(...[...pinned, ...available.slice(0, 20)].map(item => row(item, active)));
  status.classList.toggle('failed', !!error);
  status.textContent = error || (loading ? 'Loading nim-lang/packages…' : !list.childElementCount ? 'No matching packages.' :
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
