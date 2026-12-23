# NimPlay

Run a single Nim file in a browser and compare its output across compiler
versions. Forked from [PMunch's playground](https://github.com/PMunch/nim-playground-frontend/).
The site is static: a compiler download contains no user code. The program and
its output stay on the device. **Share** puts the source and selected compilers
in the URL fragment; anyone with the link can read the code. Opening a shared
link in the same tab asks before replacing unsaved edits.

## Using the playground

- Select a version in each output pane. **Compare** adds a pane (up to six).
  **Run all** or Ctrl/Cmd+Enter runs the same snapshot in every pane. Individual
  runs and **Run all** share one queue per tab. Two runs can proceed at once,
  or just one if the browser reports at most 4 GiB of RAM, a mobile device or
  a coarse primary pointer. Queued runs can be stopped before they download.
- **Diff** compares stdout line by line with the first pane, excluding stderr
  and compiler messages. It labels missing and changed empty lines and reports
  when either output exceeds 4,096 lines. **Copy output** copies the original
  output without diff annotations. Editing the source marks old results as outdated.
- Nothing is downloaded until you run or install a compiler. **Compilers**
  lists the installed packages, actual download progress, and removal controls.
  Sizes and progress count package bytes before HTTP compression, not network
  traffic. All Nim versions share one ~25 MB C toolchain, downloaded once and
  removed with the last installed Nim version. Nimony does not need it.
  HTTPS or localhost enables SHA-256 verification and Cache Storage.
  The cache is best-effort: the browser may evict packages under storage
  pressure. **Partial** packages count toward the cached total but are not
  installed. Choose **Download** or **Run** to verify the cached files and
  fetch only missing or damaged components. **Remove** clears the tab's copy
  even if storage is unavailable. Files that could not be deleted stay in the
  cached total until the manager confirms they are gone. Choose **Retry removal**
  to delete the remaining files without downloading anything.
  The manager refreshes when opened and listens for changes from
  other tabs where supported. No persistent storage permission is requested.
  Tabs check Cache Storage before downloading and use Web Locks to coordinate
  updates. A catalog digest in localStorage prevents older tabs from pruning
  a newer deployment. Without these storage and locking APIs, packages only
  last for the current page. Source and results are never saved in this cache.
- On small screens switch between **Code** and **Output**. Select a linked
  diagnostic to return to its location in `main.nim`. For runtime errors in the
  standard library, NimPlay uses the innermost valid `main.nim` stack frame if
  there is no direct location. Native stack frames usually identify a line,
  not a column. Errors without a user location remain plain text.
  Tab accepts a completion, Enter inserts a newline and Ctrl+Space requests
  suggestions for the current word. Suggestions use Nim keywords and words
  in the file, not a language server. Errors are
  collected on run, not on each edit. Use **Examples → Fix a typo** to try a
  compiler-suggested replacement.

## Local build

Use an official [Nim Linux x64 distribution](https://nim-lang.org/install_unix.html)
with compiler sources, Python 3, `curl` and [Emscripten 4.0.22](https://emscripten.org/docs/getting_started/downloads.html)
(`emcc` on PATH). The Nim catalog build uses Node 22+ and npm for the pinned
Clang/LLD binaries, WASI shim and bundler. Building Nimony alone needs `tar`,
a native C compiler and Nim 2.4.4, but not npm.

```sh
npm ci
python3 tools/build.py nim      # or: nimble wasm
python3 tools/build.py nimony   # or: nimble nimony
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

Open <http://127.0.0.1:8000/>. Either compiler can be built independently.
Switch the `nim` on PATH and repeat the Nim build to add a version. Each
build writes `public/compilers/<id>/package.json` and updates the catalog. To
regenerate the catalog after merging or removing packages, run
`python3 tools/build.py index` (or `nimble frontend`). Deploy the entire
`public/` directory. Serve `.js` as JavaScript and enable HTTP compression for
`.js`, `.wasm` and `.data`. Serve all `.gz` files **without** the
`Content-Encoding: gzip` header. The worker uses `DecompressionStream`.

`tools/nim.sha256` pins the official releases. On Linux, `tools/build-series.sh 2.4`
reproduces one CI job; other choices are `1.6`, `2.0`, `2.2` and `nimony`.
CI uses `--no-index` to build the series in parallel, assembles the shared
files once in `tools/build.py index` and tests the combined catalog before deploying
`master` to `gh-pages`. Generated files under `build/` and `public/compilers/`
are ignored. The compiler download is not part of the initial page load.

## Execution model

- **Nim** runs compiled WebAssembly, not NimScript. `src/webnim.nim` uses the
  selected compiler's C backend and standard library in a worker. Clang compiles
  the generated C files, then `wasm-ld` links a WASI executable. `src/wasi.js`
  instantiates it separately from the compiler, with empty stdin, separate
  stdout and stderr, no environment variables and no filesystem access. Compile-time
  evaluation (macros and `static`) still works; its messages and diagnostics
  are not program stdout. The editor uses the compiler's UTF-8 byte columns.

  Nim targets `wasm32` with the Linux OS profile, ARC and threads off. For
  example, `echo hostCPU, " ", defined(c)` prints `wasm32 true`. Pointers,
  exceptions, destructors and `importc` calls into the bundled C library work.
  This is **not** a Linux host: APIs missing from WASI, native libraries,
  subprocesses, arbitrary compiler/linker flags and multi-file projects are
  unsupported. C and linker errors are shown in the output pane.

  Compiler downloads use [clang-wasm](https://www.npmjs.com/package/@live-codes/clang-wasm)
  and [browser_wasi_shim](https://www.npmjs.com/package/@bjorn3/browser_wasi_shim).
  `tools/wasi.py` packages only the required tools, headers, libraries and
  notices in `public/compilers/wasi/`. The version-specific compiler itself
  uses ARC from 1.6.12 onwards and a one-shot heap on older releases.
- **Nimony** is a separate, experimental wasm32 target, pinned in
  `tools/nimony.py`. At build time, the native driver prepares standard modules
  for the standalone target. In the browser `public/assets/worker.js` passes user
  input through real WASM tools: `webparse` (Nifler) → `nimsem` (type checking)
  → `shoggoth` (lowering and dead-code elimination) → `jorogumo` (WASM emission).
  The worker routes writes to stdout and stderr separately. This is not a
  remote compiler or an emulation of Nimony with NimScript. Include `import
  std/syncio` for `echo` in Nimony; the examples use a conditional import so
  they work in both engines. Only the standard modules prebuilt in `IMPORTS`
  and their dependencies are available. No package installation, native FFI,
  external commands, or multi-file projects.
- Each run owns a new worker, heap and virtual filesystem. **Stop** terminates
  the worker. There is a 30-second execution deadline and a 256 KiB output
  limit shared by stdout and stderr, measured in UTF-8 bytes including newlines.
  A downloaded package is independent of a running instance.

## Browser tests

Build at least one package first. Build Nim and Nimony to include comparisons.
Tests use Node 22+ and start their own loopback server.

```sh
npm ci
npx playwright install chromium  # or set CHROMIUM to a local Chromium executable
npm test
```
