import { svelte } from '@sveltejs/vite-plugin-svelte';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const artifacts = process.env.NIMPLAY_ARTIFACT_BASE ?? '';
if (process.env.NIMPLAY_ARTIFACT_BASE !== undefined) {
  const url = new URL(artifacts);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (!local && url.protocol !== 'https:') ||
    artifacts !== url.origin + url.pathname ||
    !artifacts.endsWith('/artifacts/sha256/')
  )
    throw Error('Invalid NIMPLAY_ARTIFACT_BASE');
}
const wabt = readFileSync(new URL('../node_modules/wabt/index.js', import.meta.url));
export default {
  define: {
    __NIMPLAY_ARTIFACT_BASE__: JSON.stringify(artifacts),
    __NIMPLAY_WABT__: JSON.stringify({
      size: wabt.length,
      sha256: createHash('sha256').update(wabt).digest('hex'),
    }),
  },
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
