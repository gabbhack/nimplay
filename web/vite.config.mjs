import { svelte } from '@sveltejs/vite-plugin-svelte';
export default {
  plugins: [
    svelte({ configFile: false }),
    {
      name: 'preload-workspace',
      apply: 'build',
      transformIndexHtml(_, { bundle, chunk }) {
        const file = chunk.dynamicImports.find((path) =>
          bundle[path].facadeModuleId?.endsWith('/src/workspace.ts'),
        );
        if (!file) throw Error('Missing workspace chunk');
        return [{ tag: 'link', attrs: { rel: 'modulepreload', href: './' + file, crossorigin: true } }];
      },
    },
  ],
  base: './',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    license: { fileName: 'THIRD-PARTY-NOTICES.md' },
  },
  worker: { format: 'iife' },
};
