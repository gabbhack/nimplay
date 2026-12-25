<script lang="ts">
  import type { Lesson } from '../examples/index.ts';
  import type { Installation } from '../infrastructure/compiler-cache.ts';

  let { item, compilers, open }: { item: Lesson; compilers: Installation[]; open: boolean } = $props();
  const settings = $derived.by(() => {
    const labels = item.selected?.map(({ id, linux }) => {
      const name = compilers.find((c) => c.id === id)?.name ?? id;
      return linux ? `${name} (Linux ARM64)` : name;
    });
    if (!labels) return;
    if (item.flags) labels.push(item.flags);
    if (item.packages?.length) labels.push('Packages: ' + item.packages.join(', '));
    return labels.join(' · ');
  });
</script>

<!-- Render only paragraphs, bold and inline code. Keep HTML as literal text. -->
{#snippet markdown(text: string)}
  {#each text.split(/\n\n+/) as paragraph, i (i)}
    <p>
      {#each paragraph.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/) as token, j (j)}
        {#if j % 2 === 0}{token}{:else if token.startsWith('`')}<code>
            {token.slice(1, -1)}
          </code>{:else}<strong>{token.slice(2, -2)}</strong>{/if}
      {/each}
    </p>
  {/each}
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex (the scrollable lesson needs keyboard access) -->
<aside id="lesson" tabindex="0" aria-labelledby="lesson-title" hidden={!open}>
  <h2 id="lesson-title">{item.title}</h2>
  {#if settings}<small>{settings}</small>{/if}
  {@render markdown(item.description)}
  <h3>Expected output</h3>
  <pre>{item.expected}</pre>
  {@render markdown('**Try it** ' + item.task)}
</aside>
