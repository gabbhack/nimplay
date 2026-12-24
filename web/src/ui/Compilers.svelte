<script lang="ts">
  import { mb, type RunJob } from '../application/run-job.ts';
  import { sizeOf, type Installation as Compiler } from '../infrastructure/compiler-cache.ts';
  import { offlineRegistration, toggleOffline } from '../infrastructure/offline.ts';

  import type { Workspace } from './workspace.svelte.ts';
  import type { PlaygroundPane } from './panes.svelte.ts';

  let { workspace }: { workspace: Workspace } = $props();
  let dialog: HTMLDialogElement;
  let visible = $state(false);
  const inventory = $derived.by(() => {
    if (!visible) return [];
    workspace.trackDownloads();
    return [...(workspace.compilers[0]?.store.inventory ?? [])];
  });
  const total = $derived(sizeOf(inventory));
  const linux = $derived(workspace.compilers.some((c) => c.supportsLinux));
  const rows = $derived.by(() => {
    if (!visible) return [];
    const { panes, compilers } = workspace;
    const selected = panes.map((pane) => pane.compiler.installation).filter((c) => c !== undefined);
    const choices = [...compilers].sort((a, b) => Number(!!b.revision) - Number(!!a.revision));
    return Array.from(new Set([...selected, ...choices, ...inventory]), (c) => row(c, panes));
  });
  let offline = $state<boolean>();
  let busy = $state(false);
  let message = $state('');

  async function toggle() {
    if (offline === undefined) return;
    busy = true;
    message = offline ? 'Removing offline copy…' : 'Saving app…';
    try {
      await toggleOffline(offline);
      offline = !offline;
      message = '';
    } catch {
      message = offline ? 'Could not remove offline copy.' : 'Could not save app. Reconnect and retry.';
    } finally {
      busy = false;
    }
  }

  function row(c: Compiler, panes: PlaygroundPane[]) {
    const uses = (p: PlaygroundPane): p is PlaygroundPane & { compiler: RunJob } =>
      p.compiler.installation === c ||
      (!!p.compiler.installation &&
        c.engine === 'Linux' &&
        !!p.linux &&
        p.format === 'run' &&
        p.compiler.layersFor(p.linux).includes(c));
    const jobs = panes.filter(uses).map((p) => p.compiler);
    const active = jobs.find((job) => job.stage);
    const problem = !c.stage && !c.installed && [c, ...jobs].find((job) => c.canRetry(job))?.error;
    const resumable = !active && c.partial && !c.installed;
    const removeLabel = c.removalError ? 'Retry removal' : 'Remove';
    const progress: RunJob | Compiler = active || c;
    return {
      compiler: c,
      removeLabel,
      removable: !c.stage && resumable,
      disabled: !!active,
      status:
        active?.status ||
        c.removalError ||
        problem ||
        (c.stage || resumable ? c.status : `${c.status} · ${mb(c.size)}`),
      action: active
        ? active.stage === 'Queued'
          ? 'Queued'
          : 'In use'
        : c.stage
          ? 'Cancel'
          : c.installed
            ? removeLabel
            : problem
              ? 'Retry'
              : c.complete
                ? 'Verify'
                : 'Download',
      downloading: progress.stage === 'Downloading',
      bytes: progress.bytes || 0,
      size: progress.transferSize || progress.size,
      activate: () => {
        if (panes.some((p) => uses(p) && p.compiler.stage)) return;
        if (c.stage) c.request?.abort();
        else if (c.installed) void c.remove();
        else void c.install(panes.flatMap(({ compiler }) => (compiler.installation ? [compiler] : [])));
      },
    };
  }

  export function open() {
    visible = true;
    dialog.showModal();
    if (busy) return;
    busy = true;
    offlineRegistration()
      .then((value) => {
        offline = !!value?.active;
        message = '';
        busy = false;
      })
      .catch((error: unknown) => {
        offline = undefined;
        busy = false;
        message = error instanceof Error ? error.message : String(error);
      });
  }
</script>

<dialog bind:this={dialog} onclose={() => (visible = dialog.open)} id="compilers" aria-labelledby="downloads">
  <div class="toolbar">
    <h2 id="downloads">Compilers</h2>
    <div class="spacer"></div>
    <button id="dismiss" aria-label="Close" onclick={() => dialog.close()}>
      <svg><use href="#close" /></svg>
    </button>
  </div>
  <div class="toolbar offline-tools">
    <span id="offline-status" role="status">
      {message || (offline ? 'App saved. Download compilers separately.' : 'Save the app for offline use.')}
    </span>
    <div class="spacer"></div>
    <button id="offline" disabled={busy || offline === undefined} onclick={toggle}>
      {offline ? 'Disable offline' : 'Enable offline'}
    </button>
  </div>
  <div id="inventory">
    {#if visible && workspace.failure}
      {workspace.failure}
    {:else}
      {#each rows as item (item.compiler)}
        <div class="entry" title={item.compiler.revision}>
          <div>
            <strong>{item.compiler.label}</strong><span>{item.status}</span>
            <progress hidden={!item.downloading} max={item.size} value={item.bytes}></progress>
          </div>
          <button disabled={item.disabled} onclick={item.activate}>{item.action}</button>
          {#if item.removable}
            <button
              onclick={() => {
                if (!item.compiler.stage) void item.compiler.remove();
              }}
            >
              {item.removeLabel}
            </button>
          {/if}
        </div>
      {/each}
    {/if}
  </div>
  <footer>
    <span>{mb(total)} cached · Sizes before HTTP compression</span>
    <a id="linux-notices" hidden={!linux} href="compilers/linux/index.html" target="_blank" rel="noopener">
      Linux licenses and source
    </a>
  </footer>
</dialog>
