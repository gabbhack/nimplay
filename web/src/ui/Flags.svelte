<script lang="ts">
  import type { Actions } from './app.ts';
  import type { PlaygroundPane } from './panes.svelte.ts';
  let { save }: { save: Actions['applyFlags'] | undefined } = $props();
  let dialog: HTMLDialogElement, field: HTMLInputElement;
  let pane = $state.raw<PlaygroundPane>();
  let value = $state(''),
    inherit = $state(true),
    error = $state('');

  export function open(editing: PlaygroundPane | undefined, global: string) {
    pane = editing;
    inherit = editing?.inherit ?? true;
    value = editing?.flags ?? global;
    error = '';
    dialog.showModal();
    field.focus();
  }
  export function close() {
    dialog.close();
  }

  function apply(event: SubmitEvent) {
    event.preventDefault();
    try {
      save?.(pane, value, inherit);
      close();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      field.focus();
    }
  }

  function preset(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    value = event.currentTarget.dataset.flags ?? '';
    error = '';
    field.focus();
  }
</script>

<dialog bind:this={dialog} id="flag-settings" aria-labelledby="flag-title">
  <form onsubmit={apply}>
    <div class="toolbar">
      <h2 id="flag-title">{pane ? pane.compiler.name + ' · Pane flags' : 'Compiler flags'}</h2>
    </div>
    <div class="flag-options">
      <label for="compiler-flags">{pane ? 'Options for this pane' : 'Apply to all inheriting panes'}</label>
      <label id="inherit-label" hidden={!pane}>
        <input type="checkbox" id="inherit" bind:checked={inherit} /> Inherit global flags first
      </label>
      <input
        id="compiler-flags"
        bind:this={field}
        bind:value
        oninput={() => (error = '')}
        placeholder="-d:release -d:rule=90"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        aria-describedby="flag-error flag-help"
      />
      <div id="flag-error" role="alert">{error}</div>
      <div id="presets" role="group" aria-label="Replace with a preset">
        <button type="button" onclick={preset} data-flags="">Default</button>
        <button type="button" onclick={preset} data-flags="-d:release">Release</button>
        <button type="button" onclick={preset} data-flags="--opt:size">Size</button>
        <button type="button" onclick={preset} data-flags="-d:danger">Danger</button>
      </div>
      <div id="flag-help">
        <p>Separate flags with spaces. Later options override earlier ones.</p>
        <div class="flag-syntax">
          <code>--opt:none|speed|size</code>
          <code>-d:name</code> <code>-d:name=value</code> <code>--define:name</code>
          <code>--checks:on|off</code> <code>--boundChecks:on|off</code>
        </div>
        <p>
          <strong>Release</strong> optimizes for speed. <strong>Danger</strong> also disables runtime checks.
        </p>
        <p>
          In Run mode, <strong>Nim</strong> uses Clang <code>-O3</code> for speed and <code>-Os</code> for
          size. <strong>Nimony</strong> uses the same optimization pass for both.
        </p>
      </div>
    </div>
    <div class="flag-actions">
      <button type="button" id="cancel-flags" onclick={close}>Cancel</button><button id="apply-flags">
        Apply
      </button>
    </div>
  </form>
</dialog>
