<script lang="ts">
  import { tick } from 'svelte';
  import { maxCases, maxLength } from '../domain/project.ts';
  import { testCase, type ProgramInputs } from './inputs.svelte.ts';

  let { input }: { input: ProgramInputs } = $props();
  const fields: HTMLTextAreaElement[] = [];

  $effect(() => {
    if (input.open) fields[0]?.focus();
  });

  async function focusAfterEdit(index: number) {
    input.changed?.();
    await tick();
    fields[index]?.focus();
  }

  function add() {
    input.rows.push(testCase());
    void focusAfterEdit(input.rows.length - 1);
  }

  function remove(index: number) {
    input.rows.splice(index, 1);
    void focusAfterEdit(Math.min(index, input.rows.length - 1));
  }
</script>

<div
  id="program-input"
  class={{ testing: input.testing }}
  hidden={!input.open}
  oninput={() => input.changed?.()}
>
  <div class="input-tools">
    <strong>stdin · Nim only</strong>
    <label><input id="test-mode" type="checkbox" bind:checked={input.testing} /> Test cases</label>
    <div class="spacer"></div>
    <button id="add-case" hidden={!input.testing} disabled={input.rows.length >= maxCases} onclick={add}>
      + Add case
    </button>
  </div>
  <div id="inputs">
    {#each input.rows as row, index (row)}
      <div>
        <textarea
          aria-label="Input"
          placeholder="Input"
          spellcheck="false"
          maxlength={maxLength}
          bind:this={fields[index]}
          bind:value={row.input}></textarea>
        <textarea
          aria-label="Expected output"
          placeholder="Expected output"
          spellcheck="false"
          maxlength={maxLength}
          bind:value={row.expected}></textarea>
        <button aria-label="Remove case" title="Remove case" onclick={() => remove(index)}>
          <svg><use href="#close" /></svg>
        </button>
      </div>
    {/each}
  </div>
</div>
