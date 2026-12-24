import { readSettings } from './share.ts';
import type { ProjectState } from '../domain/project.ts';

const projectPrefix = 'nimplay:project:',
  draftPrefix = 'nimplay:draft:';
const latest = 'nimplay:lastDraft',
  preference = 'nimplay:autosave';
const limit = 8 * 1024 * 1024;
const settingsLimit = 4 * 1024 * 1024;
const config = 'nimplay.json';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function archiveTools() {
  return import(/* @vite-ignore */ new URL('compilers/fflate.js', document.baseURI).href) as Promise<
    typeof import('fflate')
  >;
}

async function exportZip({ source, modules, ...settings }: ProjectState) {
  const { zipSync } = await archiveTools();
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
  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = { 'main.nim': encoder.encode(source) };
  for (const [name, text] of modules) files[name] = encoder.encode(text);
  const sourceBytes = Object.values(files).reduce((n, data) => n + data.length, 0);
  files[config] = encoder.encode(JSON.stringify(settings, null, 2));
  if (sourceBytes > limit || files[config].length > settingsLimit)
    throw Error('Project exceeds ZIP limits. Use JSON instead.');
  files['nimplay.nimble'] = encoder.encode(manifest);
  download(new Blob([zipSync(files)], { type: 'application/zip' }), 'nimplay.zip');
}

const wanted = (name: string) => name.endsWith('.nim') || name === config || name.endsWith('/' + config);

// Directory readers may return only the first 100 entries of a folder.
async function directory(root: FileSystemEntry) {
  const entries = [root],
    files: [string, File][] = [];
  for (const entry of entries) {
    if (entry.isFile) {
      if (wanted(entry.name)) {
        const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail));
        files.push([entry.fullPath.slice(root.fullPath.length + 1), file]);
        if (files.length > 65) throw Error('A project can have up to 64 Nim files.');
      }
      continue;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (!batch.length) break;
      entries.push(...batch);
      if (entries.length > 4096) throw Error('Too many entries in this folder.');
    }
  }
  return files;
}

export async function readFiles(selection: File[], root?: FileSystemEntry): Promise<unknown> {
  const files: [string, File][] = root
    ? await directory(root)
    : selection.map((file) => [file.webkitRelativePath || file.name, file]);
  const names = new Map<string, number>(),
    contents = new Map<string, string>();
  let total = 0,
    count = 0;
  function include(name: string, size: number) {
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
  if (files.length === 1 && files[0] && /\.(zip|json)$/i.test(files[0][0])) {
    const [name, file] = files[0];
    if (file.size > 2 * limit) throw Error('Import exceeds 16 MiB.');
    const data = new Uint8Array(await file.arrayBuffer());
    if (/\.json$/i.test(name)) return JSON.parse(decoder.decode(data)) as unknown;
    const { unzipSync } = await archiveTools();
    const archive = unzipSync(data, {
      filter({ name, size, originalSize, compression }) {
        if (size > data.length || (!compression && size !== originalSize)) throw Error('Invalid ZIP entry.');
        return include(name, originalSize);
      },
    });
    for (const [path, size] of names) {
      if (archive[path]?.length !== size) throw Error('Incomplete ZIP entry.');
      contents.set(path, decoder.decode(archive[path]));
    }
  } else {
    for (const [name, file] of files) {
      if (include(name, file.size)) contents.set(name, decoder.decode(await file.arrayBuffer()));
    }
  }
  // Accept a single enclosing folder, including ZIPs exported by source hosts.
  const paths = [...contents.keys()];
  const prefix = contents.has('main.nim') ? '' : (paths[0]?.split('/')[0] ?? '') + '/';
  if (!contents.has(prefix + 'main.nim') || !paths.every((path) => path.startsWith(prefix))) {
    throw Error('Include main.nim at the root of the project.');
  }
  const json = contents.get(prefix + config);
  const settings =
    json !== undefined
      ? readSettings(JSON.parse(json))
      : { packages: [], locks: {}, flags: '', selected: [] };
  const modules = paths
    .filter((path) => path !== prefix + 'main.nim' && path !== prefix + config)
    .map((path) => [path.slice(prefix.length), contents.get(path)]);
  return { ...settings, source: contents.get(prefix + 'main.nim'), modules };
}

export interface ProjectCommands {
  getState: () => ProjectState;
  loadState: (state: unknown) => boolean;
}

export function historyEntry() {
  const entry: unknown = history.state;
  return entry && typeof entry === 'object'
    ? (entry as { nimplayDraft?: unknown; nimplayPosition?: unknown })
    : {};
}

export function projectStorage(
  { getState, loadState }: ProjectCommands,
  enabled: () => boolean,
  report: (error: unknown) => void,
  close: () => void,
) {
  let key: string | undefined,
    saved: string | null | undefined,
    timer: number | undefined,
    deferred = false,
    url = location.href,
    position = historyEntry().nimplayPosition;

  const currentEntry = () => url === location.href && position === historyEntry().nimplayPosition;
  const autosave = () => localStorage.getItem(preference) !== 'off';

  function flush() {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    try {
      if (!enabled() || !autosave()) return;
      // Do not overwrite another tab's changes or a draft behind a shared link.
      const id = key && localStorage.getItem(key) === saved ? key : `${draftPrefix}${Date.now()}`;
      const text = JSON.stringify(getState());
      localStorage.setItem(id, text);
      if (!url.includes('#')) localStorage.setItem(latest, id);
      key = id;
      saved = text;
      if (currentEntry() && historyEntry().nimplayDraft !== id) {
        history.replaceState({ ...historyEntry(), nimplayDraft: id }, '');
      }
    } catch (error) {
      report(error);
    }
  }
  function changed() {
    if (!enabled()) return;
    // Decoding an incoming share link can leave the old editor active.
    deferred = !currentEntry();
    if (deferred) return;
    clearTimeout(timer);
    try {
      // Reserve a separate key while this entry is still current. Navigation
      // can freeze its state before the next debounced write.
      if (!key || (!timer && localStorage.getItem(key) !== saved)) {
        key = `${draftPrefix}${Date.now()}`;
        saved = null;
        history.replaceState({ ...historyEntry(), nimplayDraft: key }, '');
      }
    } catch (error) {
      report(error);
      return;
    }
    timer = window.setTimeout(flush, 350);
  }
  function readDraft(initial: boolean) {
    if (!enabled()) return;
    try {
      if (!autosave()) return;
      const id = historyEntry().nimplayDraft || (initial && !location.hash && localStorage.getItem(latest));
      if (typeof id !== 'string' || !id.startsWith(draftPrefix)) return;
      const text = localStorage.getItem(id);
      if (text) return { id, text };
    } catch (error) {
      report(error);
    }
  }
  function cancelAutosave() {
    clearTimeout(timer);
    timer = undefined;
    deferred = false;
  }
  function openedLink(draft?: { id: string; text: string } | null) {
    cancelAutosave();
    key = draft?.id;
    saved = draft?.text;
    url = location.href;
    position = historyEntry().nimplayPosition;
    if (key && historyEntry().nimplayDraft !== key)
      history.replaceState({ ...historyEntry(), nimplayDraft: key }, '');
    close();
  }
  function open(state: unknown, draft?: string) {
    if (!loadState(state)) return;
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
    cancelAutosave,
    resumeAutosave() {
      if (deferred) changed();
    },
    autosave,
    autosaveKey: preference,
    setAutosave: (checked: boolean) => localStorage.setItem(preference, checked ? 'on' : 'off'),
    load(id: string) {
      const text = localStorage.getItem(id);
      if (!text) throw Error('Project no longer available.');
      open(JSON.parse(text), id.startsWith(draftPrefix) ? id : undefined);
    },
    remove(id: string) {
      localStorage.removeItem(id);
      if (localStorage.getItem(latest) === id) localStorage.removeItem(latest);
      if (id === key) key = undefined;
    },
    save(name: string, replace = false) {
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
