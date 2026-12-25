import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import astro from 'eslint-plugin-astro';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    'build/',
    'dist/',
    'web/.astro/',
    'public/codemirror/',
    'public/compilers/',
    'public/sw.js',
  ]),
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-implicit-coercion': ['error', { allow: ['!!', '+'] }],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-throw-literal': 'error',
    },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['tests/**/*.cjs'],
    // Playwright evaluates callbacks in the page as well as running Node code.
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: ['public/**/*.js', 'web/src/**/*.{js,svelte}'],
    ignores: ['web/src/workers/**'],
    languageOptions: { globals: { ...globals.browser, CodeMirror: 'readonly' } },
  },
  {
    files: ['src/*.js', 'web/src/workers/*.js'],
    languageOptions: { globals: globals.worker },
  },
  {
    files: ['src/offline.js'],
    // The site generator prepends both constants to the service worker.
    languageOptions: { globals: { ...globals.serviceworker, files: 'readonly', revision: 'readonly' } },
  },
  {
    files: ['**/*.ts'],
    // Astro produces virtual inline scripts outside the TypeScript projects.
    ignores: ['**/*.astro/*.ts'],
    extends: [ts.configs.strictTypeChecked],
    rules: {
      // Numeric counts are valid status text. Concise callbacks routinely return void.
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
    },
    languageOptions: {
      parserOptions: {
        project: ['web/tsconfig.json', 'web/tsconfig.worker.json', 'tests/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.{astro,svelte}'],
    extends: [ts.configs.recommended],
  },
  svelte.configs.recommended,
  {
    files: ['**/*.svelte'],
    // The Svelte version understands runes and property bindings.
    rules: { 'prefer-const': 'off', 'svelte/prefer-const': 'error' },
  },
  astro.configs.recommended,
  {
    files: ['**/*.{astro,svelte}'],
    languageOptions: { parserOptions: { parser: ts.parser } },
  },
);
