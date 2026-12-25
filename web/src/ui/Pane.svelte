<script lang="ts">
  import { jspi, smp, mb } from '../application/run-job.ts';

  import { onDestroy } from 'svelte';
  import { formatNames, type PlaygroundPane } from './panes.svelte.ts';
  import type { Actions } from './app.ts';
  import Output from './Output.svelte';

  let { pane, actions }: { pane: PlaygroundPane; actions: Actions } = $props();
  const { compiler, format, linux, result, unavailable, stale, progress } = $derived(pane);
  const { stage, missing } = $derived(progress);
  const batch = $derived(!!pane.workspace.batch);
  onDestroy(() => actions.clearHighlights(pane));
  const busy = $derived(batch || !!stage);
  const macro = $derived(format === 'macro');
  const linuxVisible = $derived(format === 'run' && (compiler.installation?.supportsLinux || !!linux));
  const flagTitle = $derived('Pane flags · ' + (pane.effective || 'Default'));
  const verb = $derived(
    format === 'check' ? 'Check' : format === 'run' ? 'Run' : 'Generate ' + (formatNames[format] ?? format),
  );
  const runTitle = $derived(
    unavailable ||
      (stage
        ? 'Stop'
        : !missing
          ? verb
          : `Download & ${verb.charAt(0).toLowerCase() + verb.slice(1)} · ${mb(missing)}`),
  );
  const status = $derived(
    unavailable
      ? 'Unavailable'
      : stage
        ? progress.status
        : progress.error
          ? 'Failed'
          : missing
            ? progress.partial
              ? `Partial · ${mb(missing)} remaining`
              : `Not downloaded · ${mb(missing)}`
            : stale
              ? 'Outdated'
              : result
                ? `Exit ${result.code}`
                : progress.complete
                  ? progress.status
                  : 'Ready',
  );

  let devices = { display: false, audio: false };
  function rememberDevices() {
    if (linux) devices = { display: linux.display, audio: linux.audio };
  }
  function changeRuntime(event: Event & { currentTarget: HTMLSelectElement }) {
    rememberDevices();
    actions.configure(pane, {
      linux: event.currentTarget.value === 'linux' ? { mode: 'single', ...devices } : undefined,
    });
  }

  function setting(update: Partial<NonNullable<typeof linux>>) {
    if (linux) actions.configure(pane, { linux: { ...linux, ...update } });
  }
  function changeMode(mode: string) {
    if (mode === 'single' || mode === 'threads' || mode === 'smp') setting({ mode });
  }
</script>

<article bind:this={pane.el}>
  <div class="pane-tools">
    <select
      class="compiler"
      aria-label="Compiler"
      title={compiler.label}
      disabled={busy}
      value={compiler.id}
      onchange={(e) => {
        rememberDevices();
        actions.switchCompiler(pane, e.currentTarget.value);
      }}
    >
      {#if !compiler.installation}<option disabled value={compiler.id}>
          {compiler.id} (unavailable)
        </option>{/if}
      {#each pane.workspace.groups as [label, choices] (label)}
        <optgroup {label}>
          {#each choices as c (c.id)}
            <option value={c.id} title={c.revision ? c.label : undefined}>{c.name}</option>
          {/each}
        </optgroup>
      {/each}
    </select>
    <select
      class="format"
      aria-label="Output format"
      title="Run the program or generate code only"
      disabled={busy}
      value={format}
      onchange={(e) => actions.configure(pane, { format: e.currentTarget.value })}
    >
      {#if unavailable}<option disabled value={format}>{format} (unavailable)</option>{/if}
      {#each pane.formats as f (f)}<option value={f}>{formatNames[f]}</option>{/each}
    </select>
    <select
      class="runtime"
      aria-label="Runtime"
      hidden={!linuxVisible}
      disabled={busy}
      value={linux ? 'linux' : 'wasi'}
      title={jspi ? 'Execution environment' : 'Linux requires WebAssembly JSPI'}
      onchange={changeRuntime}
    >
      <option value="wasi">WASI</option>
      <option value="linux" disabled={!jspi || !compiler.installation?.supportsLinux}>Linux ARM64</option>
    </select>
    <button
      class={['pane-flags', { active: !!pane.flags || !pane.inherit }]}
      aria-haspopup="dialog"
      title={flagTitle}
      aria-label={flagTitle}
      disabled={!!stage}
      onclick={() => actions.editFlags(pane)}
    >
      {pane.flags || (pane.inherit ? 'Flags' : 'Default')}
    </button>
    <span
      class={['state', { failed: !!(unavailable || progress.error || result?.code) }]}
      title={unavailable || (format === 'run' && linux ? 'Linux ARM64 · TinyCC' : progress.status)}
    >
      {status}
    </span>
    <div class="spacer"></div>
    <button
      class="single"
      title={runTitle}
      aria-label={`${runTitle} (${compiler.name})`}
      disabled={!!unavailable || (batch && !stage)}
      onclick={() => actions.runOne(pane)}
    >
      <svg><use href={stage ? '#stop' : '#play'} /></svg>
    </button>
    <button
      class="copy"
      title="Copy output"
      aria-label="Copy output"
      onclick={() => actions.copyOutput(result)}
      disabled={!result || result.escaped || (result.format !== 'run' && !!result.code)}
    >
      <svg><use href="#copy" /></svg>
    </button>
    <button
      class="duplicate"
      title="Duplicate pane"
      aria-label="Duplicate pane"
      onclick={() => actions.duplicate(pane)}
      disabled={!compiler.installation || batch || pane.workspace.panes.length >= pane.workspace.limit}
    >
      <svg><use href="#duplicate" /></svg>
    </button>
    <button
      class="close"
      title="Remove compiler"
      aria-label="Remove compiler"
      onclick={() => actions.remove(pane)}
      hidden={pane.workspace.panes.length === 1}
      disabled={batch}
    >
      <svg><use href="#close" /></svg>
    </button>
  </div>
  <div class="linux-options" hidden={!linuxVisible || !linux}>
    <select
      aria-label="Linux CPU and threads"
      disabled={busy}
      value={linux?.mode ?? 'single'}
      onchange={(e) => changeMode(e.currentTarget.value)}
    >
      <option value="single">1 CPU</option>
      <option value="threads" disabled={!compiler.installation?.threads}>1 CPU · Threads</option>
      <option value="smp" disabled={!compiler.installation?.threads || !smp}>2 CPUs · Threads</option>
    </select>
    <label>
      <input
        type="checkbox"
        class="linux-display"
        checked={linux?.display}
        disabled={busy}
        onchange={(e) => setting({ display: e.currentTarget.checked })}
      />SDL2 / SDL3 / X11
    </label>
    <label>
      <input
        type="checkbox"
        class="linux-audio"
        checked={linux?.audio}
        disabled={busy}
        onchange={(e) => setting({ audio: e.currentTarget.checked })}
      />ALSA audio
    </label>
    <small>
      {!compiler.installation?.supportsLinux || !jspi
        ? 'Linux unavailable. Choose WASI or update the compiler and browser.'
        : !compiler.installation.threads
          ? 'Threads require Nim 2.4+.'
          : !smp
            ? '2 CPUs require COOP/COEP.'
            : ''}
    </small>
  </div>
  <a
    class="build"
    hidden={!compiler.revision || !compiler.installation}
    target="_blank"
    rel="noopener noreferrer"
    title={compiler.revision}
    href={`https://github.com/nim-lang/${compiler.engine}/commit/${compiler.revision}`}
  >
    {compiler.label}{pane.saved && pane.saved !== compiler.revision
      ? ' · Saved with ' + pane.saved.slice(0, 7)
      : ''}
  </a>
  <label class="target-field" hidden={!macro && format !== 'arc'}>
    <span>{macro ? 'Macro' : 'Procedure'}</span>
    <input
      class="target"
      maxlength="128"
      spellcheck="false"
      autocomplete="off"
      disabled={busy}
      value={pane.target}
      placeholder={macro ? 'e.g. twice' : 'e.g. demo'}
      oninput={(e) => actions.configure(pane, { target: e.currentTarget.value.trim() })}
    />
  </label>
  <progress hidden={stage !== 'Downloading'} max={progress.size} value={progress.bytes}></progress>
  <Output {pane} {actions} />
</article>
