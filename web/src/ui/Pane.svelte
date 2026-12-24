<script lang="ts">
  import { jspi, smp, mb } from '../application/run-job.ts';

  import type { Actions, PlaygroundState } from './app.ts';
  type Props = Pick<PlaygroundState, 'groups' | 'batch' | 'limit'> & {
    row: PlaygroundState['rows'][number];
    actions: Actions;
    count: number;
  };
  let { row, groups, actions, batch, count, limit }: Props = $props();
  const { pane, compiler, format, linux, result, unavailable, stage, missing, stale } = $derived(row);
  const busy = $derived(batch || !!stage);
  const macro = $derived(format === 'macro');
  const linuxVisible = $derived(format === 'run' && (compiler.supportsLinux || !!linux));
  const flagTitle = $derived('Pane flags · ' + (row.flags || 'Default'));
  const verb = $derived(
    format === 'check'
      ? 'Check'
      : format === 'run'
        ? 'Run'
        : 'Generate ' + (actions.formats[format] ?? format),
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
        ? row.status
        : row.error
          ? 'Failed'
          : missing
            ? row.partial
              ? `Partial · ${mb(missing)} remaining`
              : `Not downloaded · ${mb(missing)}`
            : stale
              ? 'Outdated'
              : result
                ? `Exit ${result.code}`
                : row.complete
                  ? row.status
                  : 'Ready',
  );

  function attach(element: HTMLElement) {
    pane.el = element;
    return () => {
      pane.el = null;
    };
  }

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

<article {@attach attach}>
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
      {#each groups as [label, choices] (label)}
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
      {#each row.formats as f (f)}<option value={f}>{actions.formats[f]}</option>{/each}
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
      <option value="linux" disabled={!jspi || !compiler.supportsLinux}>Linux ARM64</option>
    </select>
    <button
      class={['pane-flags', { active: !!row.local || !row.inherit }]}
      aria-haspopup="dialog"
      title={flagTitle}
      aria-label={flagTitle}
      disabled={!!stage}
      onclick={() => actions.editFlags(pane)}
    >
      {row.local || (row.inherit ? 'Flags' : 'Default')}
    </button>
    <span
      class={['state', { failed: !!(unavailable || row.error || result?.code) }]}
      title={unavailable || (format === 'run' && linux ? 'Linux ARM64 · TinyCC' : row.status)}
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
      disabled={!compiler.installation || batch || count >= limit}
    >
      <svg><use href="#duplicate" /></svg>
    </button>
    <button
      class="close"
      title="Remove compiler"
      aria-label="Remove compiler"
      onclick={() => actions.remove(pane)}
      hidden={count === 1}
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
      <option value="threads" disabled={!compiler.threads}>1 CPU · Threads</option>
      <option value="smp" disabled={!compiler.threads || !smp}>2 CPUs · Threads</option>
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
      {!compiler.supportsLinux || !jspi
        ? 'Linux unavailable. Choose WASI or update the compiler and browser.'
        : !compiler.threads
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
    {compiler.label}{row.saved && row.saved !== compiler.revision
      ? ' · Saved with ' + row.saved.slice(0, 7)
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
      value={row.target}
      placeholder={macro ? 'e.g. twice' : 'e.g. demo'}
      oninput={(e) => actions.configure(pane, { target: e.currentTarget.value.trim() })}
    />
  </label>
  <progress hidden={stage !== 'Downloading'} max={row.size} value={row.bytes}></progress>
  <!-- Keep the elements adjacent so whitespace never becomes part of stdout. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- prettier-ignore -->
  <div class="output" tabindex="0" aria-live="polite"><canvas hidden tabindex="0" aria-label="Linux display" title="Click to focus. Tab to leave."></canvas><div class="load-error">{unavailable || row.error || ''}</div><div class="result"></div></div>
</article>
