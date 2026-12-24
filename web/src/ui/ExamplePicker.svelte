<script lang="ts">
  import { jspi } from '../application/run-job.ts';
  import { groups, type Example, type Group } from '../examples/index.ts';
  import type { Actions } from './app.ts';
  import type { Workspace } from './workspace.svelte.ts';

  let { workspace, actions }: { workspace: Workspace; actions: Actions | undefined } = $props();
  const compilers = $derived(workspace.compilers);

  function unavailable(item: Example) {
    return item.selected?.some(
      ({ id, format, linux }) =>
        !compilers.some(
          (c) =>
            c.id === id &&
            (!linux || (jspi && c.supportsLinux)) &&
            (format === 'run' || c.formats.includes(format)),
        ),
    );
  }

  function choose(select: HTMLSelectElement) {
    const id = select.value;
    select.value = '';
    for (const { items, engine } of groups) {
      const item = items.find((item) => item.id === id);
      if (!item) continue;
      if (actions?.example(item, engine)) {
        workspace.lesson = item.description ? item : undefined;
        workspace.lessonOpen = !!item.selected;
      }
      return;
    }
  }
</script>

{#snippet options(items: Group['items'])}
  {#each items as item (item.id)}
    <option value={item.id} disabled={unavailable(item)}>{item.title}</option>
  {/each}
{/snippet}

<label class="picker">
  Examples<svg><use href="#down" /></svg>
  <select
    id="examples"
    disabled={!workspace.ready || workspace.toolbar.running}
    onchange={(e) => choose(e.currentTarget)}
    aria-label="Load an example"
  >
    <option value="" disabled selected>Examples</option>
    {#each groups as group (group)}
      {#if group.label}
        <optgroup
          label={group.label}
          data-engine={group.engine}
          disabled={!!group.engine && !compilers.some((c) => c.engine === group.engine)}
        >
          {@render options(group.items)}
        </optgroup>
      {:else}
        {@render options(group.items)}
      {/if}
    {/each}
  </select>
</label>
{#if workspace.lesson}
  <button
    id="lesson-toggle"
    aria-controls="lesson"
    aria-expanded={workspace.lessonOpen}
    onclick={() => (workspace.lessonOpen = !workspace.lessonOpen)}
  >
    Lesson
  </button>
{/if}
