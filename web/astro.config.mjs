import { defineConfig } from 'astro/config';
import svelte from '@astrojs/svelte';

export default defineConfig({
  output: 'static',
  outDir: '../dist',
  integrations: [svelte()],
  build: { assetsPrefix: '.' },
  vite: {
    // Resolve worker URLs from the importing chunk, including below a site prefix.
    experimental: { renderBuiltUrl: () => ({ relative: true }) },
    build: { license: { fileName: 'THIRD-PARTY-NOTICES.md' } },
    worker: { format: 'iife' },
  },
});
