<script lang="ts">
  import type { Actions } from './app.ts';
  import { formatIssue } from './output.ts';
  import type { Diagnostic, DisplayResult, PlaygroundPane } from './panes.svelte.ts';
  let { pane, actions }: { pane: PlaygroundPane; actions: Actions } = $props();
  const result = $derived(pane.result);

  const wasm = $derived(result?.wasm);
  const time = (ms: number) => (ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : ms.toFixed(1) + ' ms');
  const normalize = (value: string) => value.replace(/\r\n/g, '\n').replace(/\n$/, '');
  const cases = $derived(
    result?.cases?.map(({ input, expected, actual, code, escaped, trap }) => ({
      input,
      expected,
      actual,
      status: trap
        ? 'Trap'
        : code
          ? `Exit ${code}`
          : escaped
            ? 'Non-UTF-8'
            : normalize(expected) === normalize(actual)
              ? 'Pass'
              : 'Fail',
    })),
  );
  let inspecting = $state(false);

  function download(data: Blob, name: string) {
    const link = document.createElement('a');
    link.download = name;
    link.href = URL.createObjectURL(data);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
</script>

{#snippet sourceLink(issue: Pick<Diagnostic, 'message' | 'location'>, text: string)}
  {#if issue.location}
    <button class="issue" disabled={pane.stale} onclick={() => actions.showIssue(pane, issue)}>{text}</button>
  {:else}
    <div class="issue">{text}</div>
  {/if}
{/snippet}

<!-- Whitespace between blocks becomes part of the preformatted output. -->
<!-- prettier-ignore -->
{#snippet messages({ diagnostics, stderr, runtime, nif, escaped }: DisplayResult)}
  {#each diagnostics as issue (issue)}
    {@render sourceLink(issue, formatIssue(issue))}
  {/each}{#if stderr}
    <div class="stderr">{#if runtime}{stderr.slice(0,runtime.index)}{@render sourceLink(runtime,runtime.text)}{stderr.slice(runtime.index+runtime.text.length)}{:else}{stderr}{/if}</div>
  {/if}{#if nif}
    <div class="nif-file">
      <button onclick={() => download(nif, 'main.nif')}>Download NIF</button>{#if escaped}Not UTF-8. Showing escaped bytes; offsets refer to the original file.{/if}
    </div>
  {:else if escaped}Non-UTF-8 stdout. Showing escaped bytes.{/if}
{/snippet}

{#snippet stdout()}
  {#if result && result.format !== 'run' && !result.code}
    <!-- prettier-ignore -->
    <div class="result">{@render messages(result)}<code bind:this={pane.stdout}></code></div>
  {:else}
    <!-- prettier-ignore -->
    <div class="result">{#if result}{@render messages(result)}{/if}<div bind:this={pane.stdout}></div></div>
  {/if}
{/snippet}

{#snippet testResults()}
  <table class="case-results">
    <thead><tr><th>Input</th><th>Expected</th><th>Actual</th><th>Status</th></tr></thead>
    <tbody>
      {#each cases ?? [] as item (item)}
        <tr>
          <td>{item.input}</td><td>{item.expected}</td><td>{item.actual}</td>
          <td class={item.status === 'Pass' ? 'pass' : 'fail'}>{item.status}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/snippet}

{#if result && (wasm || (result.linux && result.compiled))}
  <div class="wasm-bar">
    {#if result.bridgeWarning}<span>{result.bridgeWarning}</span>{/if}
    {#if result.linux}
      Linux ARM64 · TinyCC
    {:else if wasm}
      <button class="download-wasm" onclick={() => download(wasm, 'main.wasm')}>Download WASM</button>
      <button
        class="inspect-wasm"
        title="View imports and exports"
        aria-haspopup="dialog"
        aria-label={`View imports and exports, ${wasm.size} bytes`}
        onclick={() => (inspecting = true)}
      >
        {(wasm.size / 1024).toFixed(1)} KiB ▾
      </button>
    {/if}
    <div class="spacer"></div>
    <span>
      {#if result.compileMs !== undefined}Compile {time(result.compileMs)}{#if result.runMs !== undefined}
          · Run {time(result.runMs)}{/if}{/if}
    </span>
    {#if result.inputIgnored}Nimony does not support stdin or test cases.{/if}
  </div>
  {#if inspecting && wasm}
    <dialog
      class="wasm-info"
      aria-label="WebAssembly imports and exports"
      {@attach (dialog: HTMLDialogElement) => dialog.showModal()}
      onclose={() => (inspecting = false)}
    >
      <form class="toolbar" method="dialog">
        <h2>WebAssembly · {wasm.size.toLocaleString()} bytes</h2>
        <div class="spacer"></div>
        <button aria-label="Close"><svg><use href="#close" /></svg></button>
      </form>
      <div class="symbols-list">
        <strong>Imports</strong>
        <pre>{result.imports?.map((i) => `${i.kind}  ${i.module}.${i.name}`).join('\n') || 'None'}</pre>
        <strong>Exports</strong>
        <pre>{result.exports?.map((e) => `${e.kind}  ${e.name}`).join('\n') || 'None'}</pre>
      </div>
    </dialog>
  {/if}
{/if}

<!-- Keep stdout adjacent to diagnostics and preserve its text nodes across Diff updates. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- prettier-ignore -->
<div class="output" tabindex="0" aria-live="polite"><canvas hidden tabindex="0" aria-label="Linux display" title="Click to focus. Tab to leave."></canvas><div class="load-error">{pane.unavailable || pane.progress.error || ''}</div>{@render stdout()}{#if cases}{@render testResults()}{/if}</div>
