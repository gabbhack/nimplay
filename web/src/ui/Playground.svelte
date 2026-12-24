<script lang="ts">
  import { onMount } from 'svelte';
  import Packages from './Packages.svelte';
  import Compilers from './Compilers.svelte';
  import Projects from './Projects.svelte';
  import Regression from './Regression.svelte';
  import shell from '../../../public/index.html?raw';

  // Keep the existing controls in one unmanaged subtree until each component takes over.
  const body = shell.slice(shell.indexOf('>', shell.indexOf('<body')) + 1, shell.indexOf('</body>'));
  let compilersView: ReturnType<typeof Compilers>;
  let projectsView: ReturnType<typeof Projects>;
  let regressionView: ReturnType<typeof Regression>;
  onMount(() => {
    void import('../workspace.js').then(({ start }) => start({ compilersView, projectsView, regressionView }));
  });
</script>

{@html body}
<Packages />
<Compilers bind:this={compilersView} />
<Projects bind:this={projectsView} />
<Regression bind:this={regressionView} />
