# NimPlay

Run a single Nim file in a browser and compare its output across compiler
versions. Forked from [PMunch's playground](https://github.com/PMunch/nim-playground-frontend/).
The site is static: a compiler download contains no user code. The program and
its output stay on the device. **Share** puts the source and selected compilers
in the URL fragment; anyone with the link can read the code. Opening a shared
link in the same tab asks before replacing unsaved edits.

## Using the playground

- Select a version in each output pane. **Compare** adds a pane (up to six).
  **Run all** or Ctrl/Cmd+Enter runs the same snapshot with up to two concurrent
  workers. **Diff** compares stdout line by line with the first pane, excluding
  stderr and compiler messages. It marks missing lines and reports when either output
  exceeds 4,096 lines. Editing the source marks old results as outdated.
- Nothing is downloaded until you run or install a compiler. **Compilers**
  lists the installed packages, actual download progress, and removal controls.
  HTTPS or localhost enables persistent Cache Storage and SHA-256 verification;
  without Cache Storage, packages only persist in the current tab.
- On small screens switch between **Code** and **Output**. Select a diagnostic
  to return to the source location. Tab accepts a completion, Enter inserts a
  newline and Ctrl+Space requests suggestions for the current word. Suggestions
  use Nim keywords and words in the file, not a language server. Errors are
  collected on run, not on each edit. Use **Examples → Fix a typo** to try a
  compiler-suggested replacement.

## Local build

Use an official [Nim Linux x64 distribution](https://nim-lang.org/install_unix.html)
with compiler sources, Python 3, and [Emscripten 4.0.22](https://emscripten.org/docs/getting_started/downloads.html)
(`emcc` on PATH). The Nimony build also uses `curl`, `tar`, a native C compiler
and Nim 2.4.4. No Nimble packages or frontend bundler are required.

```sh
python3 tools/build.py nim      # or: nimble wasm
python3 tools/build.py nimony   # or: nimble nimony
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

Open <http://127.0.0.1:8000/>. Either compiler can be built independently.
Switch the `nim` on PATH and repeat the first command to add a version. Each
build writes `public/compilers/<id>/package.json` and updates the catalog. To
regenerate the catalog after merging or removing packages, run
`python3 tools/build.py index` (or `nimble frontend`). Deploy the entire
`public/` directory, serving `.js` as JavaScript and `.gz` as an ordinary file,
not with a `Content-Encoding: gzip` header. The worker decompresses `stdlib.gz`.

`tools/nim.sha256` pins the official releases. On Linux, `tools/build-series.sh 2.4`
reproduces one CI job; other choices are `1.6`, `2.0`, `2.2` and `nimony`.
CI builds the series in parallel and tests the combined catalog before deploying
`master` to `gh-pages`. Generated files under `build/` and `public/compilers/`
are ignored. The compiler download is not part of the initial page load.

## Execution model

- **Nim** uses `compiler/nimeval` directly in `src/nimscript.nim`. This is a
  NimScript VM, not native C compilation. Only VM-compatible code and libraries
  run. The compiler hook sends the file, row, byte column, severity and message
  separately from program output. The editor converts byte offsets to UTF-16.
  All supported Nim VMs target `wasm32` with the Linux OS profile. For example,
  `echo hostCPU, " ", defined(wasm32)` prints `wasm32 true` on every release,
  independent of the device running the browser. Nim 2.2.2 and 2.2.4 use ARC
  to keep imports such as `std/json` within the worker heap; this does not
  change the target seen by the script.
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
  external commands, or multi-file projects. Requires `DecompressionStream`.
- Each run owns a new worker, heap and virtual filesystem. **Stop** terminates
  the worker. There is a 30-second execution deadline and a 256 KiB output
  limit shared by stdout and stderr, measured in UTF-8 bytes including newlines.
  A downloaded package is independent of a running instance.

## Browser tests

Build at least one package first. Build Nim and Nimony to include comparisons.
Node 22+ is only needed for the test suite. Tests start their own loopback server.

```sh
npm ci
npx playwright install chromium  # or set CHROMIUM to a local Chromium executable
npm test
```
