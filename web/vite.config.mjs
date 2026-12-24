import { svelte } from '@sveltejs/vite-plugin-svelte';
export default {
  plugins: [svelte({ configFile: false })],
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    license: { fileName: 'THIRD-PARTY-NOTICES.md' },
  },
  worker: { format: 'iife' },
};
