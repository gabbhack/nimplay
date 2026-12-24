import { readSettings } from './share.ts';

const projectPrefix = 'nimplay:project:',
  draftPrefix = 'nimplay:draft:';
const latest = 'nimplay:lastDraft',
  preference = 'nimplay:autosave';
const limit = 8 * 1024 * 1024;
const settingsLimit = 4 * 1024 * 1024;
const config = 'nimplay.json';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function exportZip({ source, modules, ...settings }) {
  const { zipSync } = await import(/* @vite-ignore */ new URL('compilers/fflate.js', document.baseURI).href);
  const manifest = [
    'version = "0.1.0"',
    'author = "NimPlay user"',
    'description = "NimPlay project"',
    'license = "Unspecified"',
    'bin = @["main"]',
    '',
    ...settings.packages.map((spec) => `requires "${spec.replace('@', '#')}"`),
    '',
  ].join('\n');
  const entries = [
    ['main.nim', source],
    ...modules,
    [config, JSON.stringify(settings, null, 2)],
    ['nimplay.nimble', manifest],
  ];
  const encoder = new TextEncoder();
  const files = Object.fromEntries(entries.map(([name, text]) => [name, encoder.encode(text)]));
  const sourceBytes = entries.slice(0, -2).reduce((n, [name]) => n + files[name].length, 0);
  if (sourceBytes > limit || files[config].length > settingsLimit)
    throw Error('Project exceeds ZIP limits. Use JSON instead.');
  download(new Blob([zipSync(files)], { type: 'application/zip' }), 'nimplay.zip');
}

const wanted = (name) => name.endsWith('.nim') || name === config || name.endsWith('/' + config);

// Directory readers may return only the first 100 entries of a folder.
async function directory(root) {
  const entries = [root],
    files = [];
  for (const entry of entries) {
    if (entry.isFile) {
      if (wanted(entry.name)) {
        const file = await new Promise((ok, fail) => entry.file(ok, fail));
        files.push([entry.fullPath.slice(root.fullPath.length + 1), file]);
        if (files.length > 65) throw Error('A project can have up to 64 Nim files.');
      }
      continue;
    }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
      if (!batch.length) break;
      entries.push(...batch);
      if (entries.length > 4096) throw Error('Too many entries in this folder.');
    }
  }
  return files;
}

export async function readFiles(selection, root) {
  const files = root
    ? await directory(root)
    : selection.map((file) => [file.webkitRelativePath || file.name, file]);
  const names = new Map(),
    contents = new Map();
  let total = 0,
    count = 0;
  function include(name, size) {
    if (++count > 4096) throw Error('Too many entries in this project.');
    if (!wanted(name)) return false;
    if (/[\\:]/.test(name) || name.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw Error('Invalid project path.');
    }
    if (names.has(name)) throw Error('Duplicate project file.');
    if (name === config || name.endsWith('/' + config)) {
      if (
        size > settingsLimit ||
        names.has(config) ||
        [...names.keys()].some((path) => path.endsWith('/' + config))
      ) {
        throw Error('Invalid project settings.');
      }
    } else {
      total += size;
      if (total > limit) throw Error('Project files exceed 8 MiB.');
    }
    names.set(name, size);
    if (names.size > 65) throw Error('A project can have up to 64 Nim files.');
    return true;
  }
  if (files.length === 1 && /\.(zip|json)$/i.test(files[0][0])) {
    const [name, file] = files[0];
    if (file.size > 2 * limit) throw Error('Import exceeds 16 MiB.');
    const data = new Uint8Array(await file.arrayBuffer());
    if (/\.json$/i.test(name)) return JSON.parse(decoder.decode(data));
    const { unzipSync } = await import(
      /* @vite-ignore */ new URL('compilers/fflate.js', document.baseURI).href
    );
    const archive = unzipSync(data, {
      filter({ name, size, originalSize, compression }) {
        if (size > data.length || (!compression && size !== originalSize)) throw Error('Invalid ZIP entry.');
        return include(name, originalSize);
      },
    });
    for (const [path, size] of names) {
      if (archive[path].length !== size) throw Error('Incomplete ZIP entry.');
      contents.set(path, decoder.decode(archive[path]));
    }
  } else {
    for (const [name, file] of files) {
      if (include(name, file.size)) contents.set(name, decoder.decode(await file.arrayBuffer()));
    }
  }
  // Accept a single enclosing folder, including ZIPs exported by source hosts.
  const paths = [...contents.keys()];
  const prefix = contents.has('main.nim') ? '' : paths[0]?.split('/')[0] + '/';
  if (!contents.has(prefix + 'main.nim') || !paths.every((path) => path.startsWith(prefix))) {
    throw Error('Include main.nim at the root of the project.');
  }
  const settings = contents.has(prefix + config)
    ? readSettings(JSON.parse(contents.get(prefix + config)))
    : { packages: [], locks: {}, flags: '', selected: [] };
  const modules = paths
    .filter((path) => path !== prefix + 'main.nim' && path !== prefix + config)
    .map((path) => [path.slice(prefix.length), contents.get(path)]);
  return { ...settings, source: contents.get(prefix + 'main.nim'), modules };
}

export function projectStorage({ getState, loadState }, enabled, report, close) {
  let key,
    saved,
    timer,
    url = location.href,
    position = history.state?.nimplayPosition;

  const currentEntry = () => url === location.href && position === history.state?.nimplayPosition;

  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    try {
      if (!enabled() || localStorage.getItem(preference) === 'off') return;
      // Do not overwrite another tab's changes or a draft behind a shared link.
      const id = localStorage.getItem(key) === saved ? key : draftPrefix + Date.now();
      const text = JSON.stringify(getState());
      localStorage.setItem(id, text);
      if (!url.includes('#')) localStorage.setItem(latest, id);
      key = id;
      saved = text;
      if (currentEntry() && history.state?.nimplayDraft !== id) {
        history.replaceState({ ...history.state, nimplayDraft: id }, '');
      }
    } catch (error) {
      report(error);
    }
  }
  function changed() {
    if (!enabled() || !currentEntry()) return;
    clearTimeout(timer);
    if (!key) {
      // The reload history entry is already frozen when pagehide fires.
      key = draftPrefix + Date.now();
      saved = null;
      history.replaceState({ ...history.state, nimplayDraft: key }, '');
    }
    timer = setTimeout(flush, 350);
  }
  function readDraft(initial) {
    if (!enabled()) return;
    try {
      if (localStorage.getItem(preference) === 'off') return;
      const id = history.state?.nimplayDraft || (initial && !location.hash && localStorage.getItem(latest));
      if (!id || !id.startsWith(draftPrefix)) return;
      const text = localStorage.getItem(id);
      if (text) return { id, text };
    } catch (error) {
      report(error);
    }
  }
  function openedLink(draft) {
    clearTimeout(timer);
    timer = null;
    key = draft?.id;
    saved = draft?.text;
    url = location.href;
    position = history.state?.nimplayPosition;
    if (key && history.state?.nimplayDraft !== key)
      history.replaceState({ ...history.state, nimplayDraft: key }, '');
    close();
  }
  function open(state, draft) {
    if (loadState(state) === false) return;
    key = draft;
    if (key) saved = localStorage.getItem(key);
    changed();
    flush();
  }

  function list() {
    const keys = Object.keys(localStorage).filter(
      (k) => k.startsWith(projectPrefix) || k.startsWith(draftPrefix),
    );
    return keys
      .sort()
      .reverse()
      .map((id) => ({
        id,
        name: id.startsWith(draftPrefix)
          ? 'Draft · ' + new Date(Number(id.slice(draftPrefix.length))).toLocaleString()
          : id.slice(projectPrefix.length),
      }));
  }

  return {
    changed,
    flush,
    openedLink,
    readDraft,
    open,
    list,
    autosave: () => localStorage.getItem(preference) !== 'off',
    setAutosave: (checked) => localStorage.setItem(preference, checked ? 'on' : 'off'),
    load(id) {
      const text = localStorage.getItem(id);
      if (!text) throw Error('Project no longer available.');
      open(JSON.parse(text), id.startsWith(draftPrefix) ? id : null);
    },
    remove(id) {
      localStorage.removeItem(id);
      if (localStorage.getItem(latest) === id) localStorage.removeItem(latest);
      if (id === key) key = null;
    },
    save(name, replace = false) {
      const id = projectPrefix + name;
      if (!replace && localStorage.getItem(id)) return false;
      localStorage.setItem(id, JSON.stringify(getState()));
      return true;
    },
    exportJson() {
      const blob = new Blob([JSON.stringify(getState())], { type: 'application/json' });
      if (blob.size > 2 * limit) throw Error('JSON exceeds 16 MiB. Try a ZIP instead.');
      download(blob, 'nimplay-project.json');
    },
    exportZip: () => exportZip(getState()),
  };
}
