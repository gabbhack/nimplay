import { defineConfig } from 'astro/config';
import svelte from '@astrojs/svelte';

export default defineConfig({
  output: 'static',
  outDir: '../dist',
  integrations: [svelte()],
  vite: { worker: { format: 'iife' } },
});
