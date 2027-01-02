# NimPlay agent guide

NimPlay compiles and runs Nim and Nimony in the browser. Trace a run from `web/src/ui/execution.ts` through `web/src/application/run-job.ts` to `web/src/workers/`. For a saved or shared project, start in `web/src/ui/history.ts`.

Use [README.md](README.md) for current behavior and prerequisites. Consult [MIGRATION_PLAN.md](MIGRATION_PLAN.md) for migration tasks and acceptance criteria.

## Project map

Vite builds `web/index.html` in `dist/`. `web/src/start.ts` mounts `ui/Playground.svelte`, which loads the workspace on demand.

- `web/src/ui/{workspace,panes,inputs}.svelte.ts` own reactive workspace, pane and input state. `Playground.svelte`, `Pane.svelte`, `Output.svelte` and `Inputs.svelte` render it. `ExamplePicker.svelte` and `Lesson.svelte` handle examples and tutorial notes.
- `web/src/ui/app.ts` wires commands and startup. `history.ts` tracks project restoration, the saved settings and navigation. `execution.ts` coordinates runs. Keep direct DOM work for CodeMirror in `editor.ts` and `project.ts`, large output in `output.ts` and `diff.ts`, and Linux devices in `linux.ts`.
- `web/src/ui/{Packages,Compilers,Projects,Regression,Flags}.svelte` own their dialogs. `web/src/ui/package-selection.svelte.ts` tracks project pins and mounted packages. `web/src/examples/` contains the bundled examples.
- `web/src/domain/` owns project snapshots, flags, package resolution and Nimble literals. `web/src/infrastructure/` owns share links, payload validation, HTTP and storage. `web/src/application/packages.ts` coordinates installation for `Packages.svelte`.
- `web/src/application/{run-job,scheduler}.ts` own FIFO jobs. `web/src/infrastructure/{compiler-cache,installations,worker-client}.ts` own shared downloads and worker lifetimes. Protocol and classic workers live in `web/src/workers/`.
- `src/webnim.nim` bridges Nim. For Nimony, `src/webparse.nim` parses one source and `src/webpaths.nim` lets the semantic checker request active imports and includes from the worker. `src/{wasi,linux,display}.js` adapt runtimes. `tools/` contains Python builds and SDK inputs.
- `web/src/sdk/` owns the global Headless SDK API. Keep the editor catalog, channel and DOM out of its import graph. The SDK requires verified bytes for all eight compiler files, including cache reads. Keep WASI jobs in fresh Blob workers.
- `tests/browser.cjs` registers the Playwright suites. `tests/fixtures.cjs` starts the server and browser.

## Architecture rules

Use strict TypeScript throughout `web/src/`, including `<script lang="ts">` in Svelte. Keep browser and worker type environments separate.

Migrate one behavior at a time. Keep one implementation and one owner per state value. Use temporary adapters, then remove the replaced path. Keep unrelated refactors out of bug fixes.

- **Vite** (`web/vite.config.mjs`) builds one static page. Keep relative URLs and classic workers. Require no application server.
- **Svelte 5** (`web/src/ui/`): own presentation, local runes and DOM lifetimes. Preserve CodeMirror documents, undo history, focus and selections. Never share DOM ownership with legacy handlers.
- **Strict TypeScript** (`web/src/domain/`): keep resolution, snapshots, flags and resource rules pure. Domain imports must work without DOM, network or storage.
- **Operations** (`web/src/application/`) take an explicit abort signal. Keep one owner for each request and release slots, workers and timers in `finally`. Handle typed failures at the caller. `initPackages` opens package storage and closes it on workspace teardown. Validate unknown data before updating state. Reuse domain checks and the worker guards in `web/src/workers/requests.ts` where the formats match.
- **Workers** (`web/src/workers/`): version message contracts. Preserve classic `importScripts` compatibility until tested. Wire interruption to `AbortSignal` and explicit worker termination.

## Invariants

- Keep user code and output in the browser. Never run code or download dependencies on link open. Never execute Nimble scripts. Require approval for unregistered repositories.
- Keep project pins independent of the shared cache. Never substitute HEAD for a requested ref. Commit graph changes atomically; keep network waits outside IndexedDB transactions.
- Build portable project state in `ui/app.ts`. Filter mounted package files once in `domain/project.ts` when preparing a run. Capture one snapshot before queuing and use it for the regression issue link too. Preserve FIFO, SMP slot costs and independent Stop. Cancelling one pane must not abort another pane's shared download. Run must work without the library browser index.
- Enable sharing only after project restoration, even if the catalog is unavailable. Preserve the requested development revision when duplicating or saving a pane.
- Isolate runs and test cases. Keep build inputs out of runtime files. Never silently change generation to execution.
- Preserve `#b=`, `#z=`, `#c=1.`, Nim Directory links, ZIP/JSON, drafts and offline use. Disable draft restoration and autosave in `?embed=1`.
- Keep published share formats and dictionaries immutable. A different dictionary needs a new version. To reproduce v1 with the Nim 2.4.4 compiler artifacts, Python 3.14 and libzstd 1.6.0, run `python3 tools/train_share_dictionary.py | cmp - web/src/infrastructure/share-v1.json`. Normal builds use the checked-in bytes.

## Build and test

Run from the repository root with Node 24.20.0 with npm 11.19.0 and Python 3.10+. Run `node tools/npm-policy.mjs origin/master` against the PR base before `npm ci`. Verify with `npm audit signatures` and `npm audit --include=dev --audit-level=high`. Install Chromium with `node_modules/.bin/playwright install chromium` or set `CHROMIUM` to its executable.

Browser tests require `public/compilers/index.json` and matching artifacts. Reuse compatible builds. Build missing or changed bridges with `python3 tools/build.py nim` or `python3 tools/build.py nimony`. Refresh the catalog with `python3 tools/build.py index` after changing compiler packages, SDK inputs or the display worker protocol. This does not rebuild compiler bridges.

```sh
# Focused example; adjust the pattern to the changed behavior.
node --test --test-name-pattern='^(Packages:|Locks:)' tests/browser.cjs
# Full suite for the installed catalog, or one CI shard of the same suite.
npm test
NIMPLAY_TEST_SHARD=3/9 npm test
```

`python3 tools/build.py nimony` builds all pins in `tools/nimony.sha256`. Keep older pins for shared projects. Use `--revision <commit>` for Nimony HEAD.

CI splits Nim 1.6, 2.0 and 2.2 into three parts each. Inspect a part with `NIM_PART=1 tools/build-series.sh 2.2 --list`. Build that part with `NIM_PART=1 tools/build-pinned.sh 2.2` in Docker. After all release shards finish, run `tools/build-pinned.sh index` for the pinned Linux and WASI tools, then `npm run build`. Compare `build/compilers.sha256` with `tools/compilers.sha256`, including the Linux source manifest. Review digest changes before updating the committed list. Keep the complete catalog and use the same `site` artifact for tests and deployment.

For Cloudflare checks run `bash .github/wrangler/install.sh`, `.github/wrangler/node_modules/.bin/wrangler deploy --dry-run` and `node .github/wrangler/test-headers.mjs` from the repository root after building the site.

`tools/previous_site.py` downloads the last deployed site for `tests/upgrade.cjs`. If lookup or download fails, it reconstructs the offline shell and Nim 2.4.4. Keep both in sync with the service worker manifest and the compiler used by the upgrade test.

Run `npm run lint`, `npm run format:check`, `npm run check`, `npm run test:unit`, `python3 -m unittest discover -s tools`, `ruff check tools` and `ruff format --check tools` without browser or catalog. Install Ruff from `requirements-dev.txt`. Run `npm run build` after generating the catalog and after every frontend change. Use `nimble frontend` for both steps. Check upgrades with `NIMPLAY_PREVIOUS_SITE=build/previous npm run test:upgrade` using a complete saved release. Browser checks serve `dist/` unless `NIMPLAY_SITE` points to a different build. On an idle host use `node tests/startup.cjs path/to/baseline path/to/control dist` for cold navigation and `node --test tests/measure.cjs` for the first Linux SDL2 frame with Nim 2.4.4.

Use local fixtures. Run `NIMPLAY_LIVE_PACKAGES=1` only when explicitly requested.

For the standalone SDK follow [SDK.md](SDK.md). Run `npm run build:sdk -- --version 0.0.0 --public-base https://static.example.org/nimplay/` after the site build and `npm run test:sdk` with Chromium and GnuPG. Keep `build/sdk-site/` separate from `dist/`. Sign only on the release machine.

## Generated files

Edit generators, not `build/`, `public/compilers/`, `public/sw.js` or `dist/`. Leave vendored `public/codemirror/` alone unless explicitly required. `tools/static_site.py` moves verified components to `dist/artifacts/sha256/`, minifies distribution copies and hashes final assets for offline use. Limit immutable caching to these paths in `public/_headers`. Keep legacy digest redirects and 404s uncached in `src/not-found.js`. Keep the notices and download page in `dist/`. `tools/linux_notices.py` stages the matching archives and checksums for `tools/publish_linux_sources.py` to publish on GitHub Releases before the Cloudflare deployment.

## Release

1. Bump `version` in `playnim.nimble`. Keep the private npm package, compiler catalog and standalone SDK versions independent.
2. Check the [Build workflow](.github/workflows/build.yml) for the merged `master` commit. Verify the site build, browser tests and upgrade from the previous site.
3. Create a new `v<version>` tag on the verified commit, push it and publish a GitHub Release from that tag. Include user-visible changes. Cloudflare Workers Static Assets serves the separately deployed `site` artifact. Follow [SDK.md](SDK.md) for a standalone SDK release.

## Before finishing

Add a failing regression test for each behavior fix, then verify it passes. Run affected suites and `git diff --check`. Report checks, skips and missing prerequisites. Update this guide when ownership, paths or commands change.
