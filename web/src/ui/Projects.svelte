<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    historyEntry,
    projectStorage,
    readFiles,
    type ProjectCommands,
  } from '../infrastructure/projects.ts';

  type Commands = ProjectCommands & {
    notice: (message: string) => void;
  };
  type Entry = { id: string; name: string };
  let storage: ReturnType<typeof projectStorage> | undefined;
  let notice: Commands['notice'];
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let folder: HTMLInputElement;
  let file: HTMLInputElement;
  let pending: object | undefined;
  let autosave = $state(false);
  let entries = $state.raw<Entry[]>([]);
  let status = $state('');

  function report(error: unknown) {
    status =
      error instanceof Error && ['QuotaExceededError', 'SecurityError'].includes(error.name)
        ? 'Local storage unavailable or full. Export your project to keep it.'
        : error instanceof Error
          ? error.message
          : String(error);
    if (!dialog.open) notice(status);
  }

  export function init(commands: Commands) {
    notice = commands.notice;
    storage = projectStorage(
      commands,
      () => autosave,
      report,
      () => {
        pending = undefined;
        dialog.close();
      },
    );
    preference();
    return storage;
  }

  export function open() {
    if (!storage) return;
    dialog.showModal();
    status = '';
    storage.flush();
    try {
      entries = storage.list();
    } catch (error) {
      report(error);
    }
  }

  function load(id: string) {
    try {
      storage?.load(id);
    } catch (error) {
      report(error);
    }
  }

  function remove({ id, name }: Entry) {
    if (!storage || !confirm(`Delete “${name}” from this device?`)) return;
    try {
      storage.remove(id);
      entries = storage.list();
    } catch (error) {
      report(error);
    }
  }

  function save(event: SubmitEvent) {
    event.preventDefault();
    if (!storage) return;
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    try {
      if (!storage.save(name)) {
        if (!confirm(`Replace “${name}” on this device?`)) return;
        storage.save(name, true);
      }
      input.value = '';
      status = 'Saved on this device.';
      entries = storage.list();
    } catch (error) {
      report(error);
    }
  }

  function preference(checkbox?: HTMLInputElement) {
    if (!storage) return;
    try {
      if (checkbox) storage.setAutosave(checkbox.checked);
      autosave = storage.autosave();
      if (!autosave) storage.cancelAutosave();
      else if (checkbox) storage.changed();
      status = autosave ? 'Autosave enabled.' : 'Autosave off. Existing drafts are kept.';
    } catch (error) {
      if (checkbox) checkbox.checked = autosave;
      report(error);
    }
  }

  async function importProject(files: FileList, root?: FileSystemEntry) {
    const request = (pending = {});
    try {
      const state = await readFiles([...files], root);
      if (pending === request) storage?.open(state);
    } catch (error) {
      if (pending === request) report(error);
    }
  }

  function choose(picker: HTMLInputElement) {
    if (picker.files?.length) void importProject(picker.files);
    picker.value = '';
  }

  function drop(event: DragEvent) {
    const data = event.dataTransfer;
    if (!storage || !data?.types.includes('Files')) return;
    const first = data.items[0];
    const entry = first && 'webkitGetAsEntry' in first ? first.webkitGetAsEntry() : undefined;
    // CodeMirror handles individual text files dropped directly on the editor.
    if (
      !entry?.isDirectory &&
      data.files.length === 1 &&
      !/\.(zip|json)$/i.test(data.files[0]?.name ?? '') &&
      event.target instanceof Element &&
      event.target.closest('.CodeMirror')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    void importProject(data.files, entry?.isDirectory ? entry : undefined);
  }

  async function download(archive: boolean) {
    try {
      if (archive) await storage?.exportZip();
      else storage?.exportJson();
    } catch (error) {
      report(error);
    }
  }

  onDestroy(() => {
    pending = undefined;
    storage?.flush();
  });
</script>

<svelte:window
  onpagehide={() => storage?.flush()}
  onstorage={(event: StorageEvent) => {
    if (event.key === storage?.autosaveKey || event.key === null) preference();
    // Another tab wrote this draft while a local edit was still pending.
    if (event.key === historyEntry().nimplayDraft) storage?.flush();
  }}
  ondropcapture={drop}
  ondragover={(event: DragEvent) => {
    if (storage && event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }}
/>
<svelte:document
  onvisibilitychange={() => {
    if (document.hidden) storage?.flush();
  }}
/>

<dialog
  bind:this={dialog}
  id="project-manager"
  aria-labelledby="project-title"
  onclose={() => {
    pending = undefined;
  }}
>
  <div class="toolbar">
    <h2 id="project-title">Projects</h2>
    <div class="spacer"></div>
    <button id="close-projects" aria-label="Close" onclick={() => dialog.close()}>
      <svg><use href="#close" /></svg>
    </button>
  </div>
  <div class="project-body">
    <label>
      <input
        id="autosave"
        type="checkbox"
        checked={autosave}
        onchange={(event) => preference(event.currentTarget)}
      /> Autosave drafts on this device
    </label>
    <form onsubmit={save}>
      <input
        bind:this={input}
        id="project-name"
        placeholder="Project name"
        aria-label="Project name"
        maxlength="80"
        required
      />
      <button id="save-project">Save copy</button>
    </form>
    <div id="project-status" role="status">{status}</div>
    <div id="project-list">
      {#each entries as entry (entry.id)}
        <div>
          <span>{entry.name}</span>
          <button aria-label={'Open ' + entry.name} onclick={() => load(entry.id)}>Open</button>
          <button aria-label={'Delete ' + entry.name} onclick={() => remove(entry)}>Delete</button>
        </div>
      {:else}
        No projects saved here yet.
      {/each}
    </div>
  </div>
  <div class="project-transfer">
    <div>
      Drop a folder or ZIP containing <code>main.nim</code>. Only Nim sources and <code>nimplay.json</code> are
      read.
    </div>
    <div>
      <button id="import-folder" onclick={() => folder.click()}>Open folder</button>
      <input
        bind:this={folder}
        id="folder-file"
        type="file"
        webkitdirectory
        multiple
        hidden
        onchange={() => choose(folder)}
      />
      <button id="import-project" onclick={() => file.click()}>Open ZIP / JSON</button>
      <input
        bind:this={file}
        id="project-file"
        type="file"
        accept=".zip,.json"
        hidden
        onchange={() => choose(file)}
      />
    </div>
    <div>
      <button id="export-zip" onclick={() => download(true)}>Export ZIP + .nimble</button>
      <button id="export-json" onclick={() => download(false)}>Export JSON</button>
    </div>
  </div>
</dialog>
