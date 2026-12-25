<script lang="ts">
  import { onMount } from 'svelte';
  import { embedded } from './commands.ts';
  import Packages from './Packages.svelte';
  import { packageButton } from './package-selection.svelte.ts';
  import type { Actions, Controls } from './app.ts';
  import Compilers from './Compilers.svelte';
  import Projects from './Projects.svelte';
  import Regression from './Regression.svelte';
  import Flags from './Flags.svelte';
  import Pane from './Pane.svelte';
  import Inputs from './Inputs.svelte';
  import ExamplePicker from './ExamplePicker.svelte';
  import Lesson from './Lesson.svelte';
  import { ProgramInputs } from './inputs.svelte.ts';

  import { Workspace } from './workspace.svelte.ts';

  const workspace = new Workspace();
  const input = new ProgramInputs();
  type Dialog = { open(): void };
  let packagesView: Dialog,
    compilersView: Dialog,
    projectsView: Controls['projectsView'] & Dialog,
    regressionView: Controls['regressionView'] & Dialog,
    flagDialog: Controls['flagDialog'],
    editorHost: HTMLElement;
  let actions = $state.raw<Actions>();
  $effect(() => actions?.drawOutputs());
  let view = $state('editor'),
    width = $state(55);
  let diff = $state(false),
    sync = $state(true),
    hide = $state(false),
    spaces = $state(false),
    comments = $state(false);
  let count = $state(0),
    current = $state(0);

  function split(percent: number) {
    width = Math.min(70, Math.max(30, percent));
  }

  const ui: Controls['ui'] = {
    view(name) {
      document.body.dataset.view = name;
      view = name;
    },
    changes(total, selected = 0) {
      count = total;
      current = selected;
    },
    get diff() {
      return diff;
    },
    get sync() {
      return sync;
    },
    get hide() {
      return hide;
    },
    get spaces() {
      return spaces;
    },
    get comments() {
      return comments;
    },
  };

  onMount(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function launch(client: typeof import('../workspace.ts')) {
      if (signal.aborted) return;
      actions = client.start({
        workspace,
        projectsView,
        regressionView,
        editorHost,
        input,
        flagDialog,
        ui,
        signal,
      });
      return actions.load();
    }
    void import('../workspace.ts').then(launch).catch(() => {
      if (signal.aborted) return;
      workspace.failure = 'Could not load the workspace. Reload the page.';
      ui.view('results');
    });
    return () => controller.abort();
  });
</script>

<svelte:document onkeydown={actions?.shortcut} />
<svg class="symbols" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <symbol id="play" viewBox="0 0 16 16"><path d="M4 2.5 13 8l-9 5.5Z" fill="currentColor" /></symbol>
  <symbol id="stop" viewBox="0 0 16 16"><path d="M3 3h10v10H3z" fill="currentColor" /></symbol>
  <symbol id="download" viewBox="0 0 16 16">
    <path d="M8 1.5V10M4.5 6.5 8 10l3.5-3.5M2 10v3.5h12V10" />
  </symbol>
  <symbol id="plus" viewBox="0 0 16 16"><path d="M8 2v12M2 8h12" /></symbol>
  <symbol id="link" viewBox="0 0 16 16">
    <path d="m6 10 4-4M7.5 4l1.4-1.4a3.3 3.3 0 0 1 4.6 4.7L12 8.6M4 7.5 2.5 9a3.3 3.3 0 0 0 4.6 4.6L8.7 12" />
  </symbol>
  <symbol id="copy" viewBox="0 0 16 16">
    <rect x="5.5" y="5.5" width="8" height="9" rx="1" /><path d="M3 11H2V1.5h8V3" />
  </symbol>
  <symbol id="duplicate" viewBox="0 0 16 16">
    <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" /><path
      d="M5.5 12v1a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5V7A1.5 1.5 0 0 0 13 5.5h-1M4 6h4M6 4v4"
    />
  </symbol>
  <symbol id="close" viewBox="0 0 16 16"><path d="m3 3 10 10M13 3 3 13" /></symbol>
  <symbol id="down" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" /></symbol>
</svg>
<header>
  {#snippet brand()}<img src="assets/logo.svg" alt="Nim" />Playground{/snippet}
  {#if embedded}
    <button
      class="brand"
      title="Open this example in NimPlay"
      disabled={!workspace.restored}
      onclick={actions?.openExample}
      onauxclick={(event) => {
        if (event.button === 1) event.currentTarget.click();
      }}
    >
      {@render brand()}
    </button>
  {:else}
    <a class="brand" href="./" aria-label="Nim Playground">{@render brand()}</a>
  {/if}
  <div class="spacer"></div>
  <button
    id="commands"
    aria-label="Commands"
    title="Commands (Ctrl / Cmd + K)"
    aria-haspopup="dialog"
    disabled
  >
    <svg viewBox="0 0 16 16"><path d="m2 3 5 5-5 5m6-1h6" /></svg><span>Commands</span><kbd>Ctrl K</kbd>
  </button>
  <button
    id="manage"
    disabled={!actions}
    onclick={() => {
      compilersView.open();
      actions?.refreshDownloads();
    }}
  >
    <svg><use href="#download" /></svg>Compilers
  </button>
  <button
    id="share"
    disabled={!workspace.restored}
    onclick={actions?.share}
    title="Copy a link to this code. Shift-click for older NimPlay versions."
  >
    <svg><use href="#link" /></svg>Share
  </button>
  <a class="github" href="https://github.com/gabbhack/nimplay" target="_blank" rel="noopener">GitHub ↗</a>
  <div id="actions">
    <button
      id="run"
      title={workspace.toolbar.title}
      disabled={workspace.toolbar.disabled}
      onclick={actions?.run}
    >
      <svg><use href={workspace.toolbar.running ? '#stop' : '#play'} /></svg><span>
        {workspace.toolbar.label}
      </span>
    </button>
  </div>
</header>
<nav aria-label="Workspace">
  <button data-view="editor" aria-pressed={view === 'editor'} onclick={() => actions?.view('editor')}>
    Code
  </button><button
    data-view="results"
    aria-pressed={view === 'results'}
    onclick={() => actions?.view('results')}
  >
    Output
  </button>
</nav>
<main style:--split={`${width}%`}>
  <section id="source" aria-label="Source code" inert={workspace.restored === undefined}>
    <div class="toolbar">
      <ExamplePicker {workspace} {actions} />
      <button
        id="projects"
        disabled={!workspace.restored || embedded}
        onclick={() => projectsView.open()}
        aria-haspopup="dialog"
      >
        Projects
      </button>
      <button
        id="flags"
        disabled={!actions}
        class={{ active: !!workspace.flags }}
        title={workspace.flags || 'Compiler flags'}
        onclick={() => actions?.editFlags()}
        aria-haspopup="dialog"
      >
        Flags
      </button>
      <button
        id="packages"
        aria-haspopup="dialog"
        disabled={packageButton.disabled}
        title={packageButton.title}
        onclick={() => packagesView.open()}
      >
        Packages<span hidden={packageButton.hidden}>{packageButton.text}</span>
      </button>
      <div class="spacer"></div>
      <button id="smaller" title="Decrease font size" aria-label="Decrease font size">A−</button>
      <button id="larger" title="Increase font size" aria-label="Increase font size">A+</button>
    </div>
    {#if workspace.lesson}
      {#key workspace.lesson}
        <Lesson item={workspace.lesson} compilers={workspace.compilers} open={workspace.lessonOpen} />
      {/key}
    {/if}
    <div id="files">
      <div id="file-tabs" role="group" aria-label="Project files"></div>
      <button id="add-file" aria-label="New file" title="New file" aria-haspopup="dialog">
        <svg><use href="#plus" /></svg>
      </button>
      <div class="spacer"></div>
      <button
        id="input"
        disabled={!actions}
        class={{ active: input.active }}
        aria-expanded={input.open}
        aria-controls="program-input"
        onclick={() => input.toggle()}
      >
        Input
      </button>
      <button id="rename-file" hidden aria-haspopup="dialog">Rename</button>
      <button id="delete-file" hidden aria-label="Delete file" title="Delete file">
        <svg><use href="#close" /></svg>
      </button>
    </div>
    <div id="editor" bind:this={editorHost}></div>
    <Inputs {input} />
    <div id="hints" hidden></div>
    <div id="diagnostic" hidden><span></span><button hidden title="Apply suggestion"></button></div>
  </section>
  <!-- A focusable ARIA separator uses the arrow keys to resize the two panes. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    id="divider"
    role="separator"
    tabindex="0"
    aria-label="Resize editor"
    aria-orientation="vertical"
    aria-valuemin="30"
    aria-valuemax="70"
    aria-valuenow={Math.round(width)}
    onpointerdown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
    onpointermove={(e) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) split((e.clientX * 100) / innerWidth);
    }}
    ondblclick={() => split(55)}
    onkeydown={(e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') split(width + (e.key === 'ArrowLeft' ? -2 : 2));
    }}
  ></div>
  <section id="results" aria-label="Results">
    <div class="toolbar">
      <strong>Output</strong>
      <div class="spacer"></div>
      <button
        id="regression"
        aria-haspopup="dialog"
        disabled={!workspace.ready}
        onclick={() => regressionView.open()}
      >
        Find regression
      </button>
      <button
        id="diff"
        aria-pressed={diff}
        hidden={workspace.panes.length < 2}
        disabled={!workspace.canDiff}
        onclick={() => {
          diff = !diff;
        }}
      >
        Diff
      </button>
      <button id="compare" disabled={!workspace.compare} onclick={actions?.compare}>
        <svg><use href="#plus" /></svg>Compare
      </button>
    </div>
    <div id="diff-tools">
      <button id="diff-next" disabled={!count} onclick={actions?.advance}>
        Next change{current ? ` · ${current}/${count}` : ''}
      </button>
      <label><input id="diff-sync" type="checkbox" bind:checked={sync} />Sync scroll</label>
      <label>
        <input id="diff-hide" type="checkbox" bind:checked={hide} />Hide common
      </label>
      <label>
        <input id="diff-spaces" type="checkbox" bind:checked={spaces} />Ignore whitespace
      </label>
      <label>
        <input id="diff-comments" type="checkbox" bind:checked={comments} />Ignore compiler comments
      </label>
    </div>
    <div id="panes" onscrollcapture={actions?.scroll}>
      {#if workspace.failure}{workspace.failure}{/if}
      {#if actions}
        {#each workspace.panes as pane (pane)}
          <Pane {pane} {actions} />
        {/each}
      {/if}
    </div>
  </section>
</main>
<dialog id="command-palette" aria-label="Commands">
  <div class="toolbar">
    <input
      id="command-search"
      type="text"
      role="combobox"
      aria-expanded="true"
      aria-controls="command-list"
      aria-label="Find a command"
      aria-autocomplete="list"
      placeholder="Find a command…"
      autocomplete="off"
    />
    <button aria-label="Close"><svg><use href="#close" /></svg></button>
  </div>
  <div id="command-list" role="listbox" aria-label="Matching commands"></div>
  <div id="no-command" role="status" hidden>No matching commands</div>
</dialog>
<dialog id="file-dialog" aria-labelledby="file-title">
  <form>
    <div class="toolbar"><h2 id="file-title">New file</h2></div>
    <div class="package-info">
      <label for="file-name">File name</label>
      <input
        id="file-name"
        placeholder="helpers.nim"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        maxlength="200"
        aria-describedby="file-error"
        required
      />
      <div id="file-error" role="alert"></div>
      Nim modules can also use paths like<code>lib/helpers.nim</code>. Nimony only compiles
      <code>main.nim</code>.
    </div>
    <div class="file-actions">
      <button type="button" id="cancel-file">Cancel</button><button id="save-file">Create</button>
    </div>
  </form>
</dialog>
{#if workspace.shareUnavailable}
  <div class="notice" role="alert">
    Could not load the shared project. <button onclick={() => location.reload()}>Reload to retry</button>
  </div>
{/if}
<div id="notice" class="notice" role="status" hidden></div>

<Packages bind:this={packagesView} />
<Flags bind:this={flagDialog} save={actions?.applyFlags} />
<Compilers {workspace} bind:this={compilersView} />
<Projects bind:this={projectsView} />
<Regression bind:this={regressionView} />
