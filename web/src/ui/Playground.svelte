<script lang="ts">
  import { onMount } from 'svelte';
  import Packages from './Packages.svelte';
  import shell from '../../../public/index.html?raw';

  // Keep the existing controls in one unmanaged subtree until each component takes over.
  const body = shell.slice(shell.indexOf('>', shell.indexOf('<body')) + 1, shell.indexOf('</body>'));
  onMount(() => { void import('../workspace.js'); });
</script>

{@html body}
<Packages />
