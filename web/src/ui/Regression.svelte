<script lang="ts">
  import { onDestroy } from 'svelte';
  import { createScan, estimate } from './regression.js';
  import type { catalog } from '../infrastructure/compiler-cache.ts';

  type Compiler = Awaited<ReturnType<typeof catalog>>[number];
  type Commands = {
    compilers: Compiler[];
    snapshot: () => unknown;
    issueLink: (ids: string[], format: string) => Promise<string>;
    copy: (text: string, message: string) => void;
    notice: (message: string) => void;
  };
  type Row = { id: string; changed: boolean; label: string; text: string };
  let commands: Commands;
  let dialog: HTMLDialogElement;
  let first: HTMLSelectElement;
  let comparison: HTMLSelectElement;
  let scan: ReturnType<typeof createScan> | undefined;
  let versions = $state.raw<Compiler[]>([]);
  let from = $state('');
  let to = $state('');
  let compare = $state('check');
  let mode = $state('linear');
  let rows = $state.raw<Row[]>([]);
  let running = $state(false);
  let status = $state('');
  let issueError = $state('');
  let size = $state('');

  const checks = $derived(versions.filter((c) => c.formats.includes('check')));
  const available = $derived(compare === 'check' ? checks : versions);
  const range = $derived(
    available.slice(
      available.findIndex((c) => c.id === from),
      available.findIndex((c) => c.id === to) + 1,
    ),
  );
  const binary = $derived(mode === 'binary');
  const format = $derived(['exit', 'stdout'].includes(compare) ? 'run' : compare);

  export function init(actions: Commands) {
    commands = actions;
    const stable = commands.compilers.filter((c) => c.engine === 'Nim' && !c.revision).reverse();
    const devel = commands.compilers.find((c) => c.id === 'devel');
    versions = devel ? [...stable, devel] : stable;
    if (checks.length < 2) compare = 'wasm';
    return close;
  }

  function refreshSize() {
    size =
      available.length < 2
        ? 'At least two Nim versions are required.'
        : range.length < 2
          ? 'Choose an earlier start version.'
          : estimate(range, format, binary);
  }

  function clear() {
    scan?.stop();
    scan = undefined;
    rows = [];
    status = '';
    issueError = '';
  }

  function reset() {
    clear();
    if (!available.some((c) => c.id === from)) from = available[0]?.id || '';
    if (!available.some((c) => c.id === to)) to = available.at(-1)?.id || '';
    refreshSize();
  }

  export function open() {
    reset();
    dialog.showModal();
    first.focus();
  }

  function close() {
    clear();
    dialog.close();
  }

  function report(checked: Row[], message: string, done: boolean) {
    rows = checked;
    status = message;
    issueError = '';
    running = !done;
    if (done) refreshSize();
  }

  function toggle() {
    if (running) return scan?.stop();
    const label = comparison.selectedOptions[0]!.textContent;
    scan = createScan(commands, { range, binary, compare, comparison: label, format }, report);
    scan.search();
  }

  async function copyIssue() {
    const current = scan;
    if (!current) return;
    try {
      const text = await current.issue();
      if (scan === current) commands.copy(text, 'GitHub issue copied');
    } catch (error) {
      if (scan !== current) return;
      const message = error instanceof Error ? error.message : String(error);
      issueError = ' ' + message;
      commands.notice(message);
    }
  }

  onDestroy(() => scan?.stop());
</script>

<dialog
  bind:this={dialog}
  id="regression-dialog"
  aria-labelledby="regression-title"
  oncancel={clear}
  onclose={() => {
    if (!dialog.open) clear();
  }}
  onchange={reset}
>
  <div class="toolbar">
    <h2 id="regression-title">Find regression</h2>
    <div class="spacer"></div>
    <button aria-label="Close" onclick={close}><svg><use href="#close" /></svg></button>
  </div>
  <div class="regression-body">
    <div class="regression-options">
      <label>
        From Nim<select bind:this={first} id="regression-from" bind:value={from} disabled={running}>
          {#each available as compiler (compiler.id)}
            <option value={compiler.id}>{compiler.id}</option>
          {/each}
        </select>
      </label>
      <label>
        To Nim<select id="regression-to" bind:value={to} disabled={running}>
          {#each available as compiler (compiler.id)}
            <option value={compiler.id}>{compiler.id}</option>
          {/each}
        </select>
      </label>
      <label>
        Compare<select bind:this={comparison} id="regression-compare" bind:value={compare} disabled={running}>
          <option value="check" disabled={checks.length < 2}>Nim Check</option>
          <option value="wasm">Compilation</option>
          <option value="exit">Exit code</option>
          <option value="stdout">stdout</option>
        </select>
      </label>
      <label>
        Search<select
          id="regression-mode"
          bind:value={mode}
          disabled={running}
          aria-describedby="regression-help"
        >
          <option value="linear">Linear scan</option>
          <option value="binary">Binary search</option>
        </select>
      </label>
    </div>
    <p id="regression-help">
      {binary
        ? 'Binary search assumes a monotone change. It can miss a regression that later disappears.'
        : 'Linear scan compares every version with the first.'}
      The first Nim pane supplies the flags.
      {#if compare === 'check'}Check stops after semantic analysis.{/if}
      {#if compare === 'wasm'}Compilation builds and links WASM without running it.{/if}
      {#if available.length < versions.length}Only versions with Check are listed.{/if}
    </p>
    <div id="regression-size" role="status">{size}</div>
    <table hidden={!rows.length} aria-label="Checked versions">
      <thead><tr><th>Nim</th><th>Vs. first</th><th>Result</th></tr></thead>
      <tbody>
        {#each rows as row (row.id)}
          <tr class={{ changed: row.changed }}>
            <td>{row.id}</td>
            <td>{row.label}</td>
            <td>
              {#if row.text.length > 300}
                <details><summary>{row.text.slice(0, 120)}…</summary>{row.text}</details>
              {:else}
                {row.text}
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <footer>
    <strong id="regression-status" role="status">{status}{issueError}</strong>
    <button id="regression-copy" disabled={running || !rows.length} onclick={copyIssue}>
      <svg><use href="#copy" /></svg>Copy GitHub issue
    </button>
    <button id="regression-start" class={{ running }} disabled={range.length < 2} onclick={toggle}>
      {running ? 'Stop' : 'Start scan'}
    </button>
  </footer>
</dialog>
