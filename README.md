# NimPlay

Run a single Nim file in a browser and compare its output or generated code
across compiler versions. Forked from [PMunch's playground](https://github.com/PMunch/nim-playground-frontend/).
The site is static: a compiler download contains no user code. The program and
its output stay on the device. **Share** puts the source, flags, compiler
versions and output formats in the URL fragment; anyone with the link can read them.
Opening a shared link in the same tab asks before discarding source or flag edits.

## Using the playground

- Select a compiler version and an output format in each pane. **Run** (the
  default) executes the program. Choose a [code format](#generated-code) to
  compile without running it. **Compare** adds a pane (up to six).
- Ctrl/Cmd+Enter or the main button processes the same snapshot in every pane,
  using each pane's selection. Individual and batch jobs share one queue per
  tab. Two jobs can proceed at once, or just one if the browser reports at most
  4 GiB of RAM, a mobile device or a coarse primary pointer. Queued jobs can
  be stopped before they download.
- **Diff** compares stdout or generated code line by line against the first
  pane. Only results for the same source revision and format are compared.
  Compiler messages and stderr are excluded. Diff labels missing and changed
  empty lines and reports when either output exceeds 4,096 lines. **Copy output**
  copies the original output without diff annotations. Editing the source or
  applying different compiler flags marks old results as outdated.
- Nothing is downloaded until you use or install a compiler. **Compilers**
  lists the installed packages, actual download progress, and removal controls.
  Sizes and progress count package bytes before HTTP compression, not network
  traffic. All Nim versions share one ~25 MB C toolchain, downloaded once and
  removed with the last installed Nim version. Nimony does not need it.
  HTTPS or localhost enables SHA-256 verification and Cache Storage.
  The cache is best-effort: the browser may evict packages under storage
  pressure. **Partial** packages count toward the cached total but are not
  installed. **Not verified** means all files are present, but this tab has
  not checked them together yet (for example after a reload or SDK repair).
  **Verify** checks the package without running it. **Download**, **Verify**,
  **Run** and **Generate** check the bytes read from storage and fetch only
  missing or damaged components. **Remove** clears the tab's copy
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

## Examples and compiler flags

Try **Examples → Cellular automaton**, then set `-d:rule=90` in **Flags** and
run again to see a different pattern. Other shared examples include an ASCII
Mandelbrot set, edit distance and a program that prints the compiler settings.
The **Nimony only** examples demonstrate sum types and pattern matching,
`ErrorCode`, overflow detection and nullable references. **Nim only** includes
JSON and a call to WASI libc's `qsort` with a Nim callback. Engine-specific
examples temporarily select compatible panes. The WASI example switches JS
panes to **Run** because JavaScript cannot call WASI libc. Pick a shared example
to restore your previous comparison, unless you changed the panes yourself.

**Flags** applies to all panes, for both **Run** and **Generate**. Choose a
preset or enter space-separated options (up to 512 characters). **Default**
clears the field. Later options override earlier ones, so `-d:release --opt:size`
keeps the `release` symbol but optimizes for size.

| Option | Effect |
| --- | --- |
| `-d:name`, `-d:name=value` (also `--define:`) | Set a conditional symbol or override a compile-time value, e.g. `-d:pilot=Ada`. Values can contain letters, digits, `_`, `+`, `-` and `.`. |
| `--opt:none`, `--opt:speed`, `--opt:size` | In Nim **Run**, select Clang `-O0` (default), `-O3` or `-Os`. Nimony uses the same `shoggoth opt` pass for speed and size after dead-code elimination. |
| `-d:release` | Define `release` and select speed optimization. |
| `-d:quick` | Nim disables runtime checks without enabling optimization. Nimony treats `quick` as an ordinary symbol. |
| `-d:danger` | Define `danger`, select speed optimization and disable runtime checks. Nim also defines `release`; Nimony does not. |
| `--checks:on/off`, `--boundChecks:on/off` | Toggle runtime checks or just bounds checking. Nimony supports bounds and range checks. |

Nim passes these settings to the selected backend even when generating code
without Clang. Nimony's definitions and check settings apply to the user module,
not its precompiled standard library. Its NIF output precedes optimization.
Optimizing can take longer to compile. The playground does not forward arbitrary
options or pragmas to Clang or the linker.

## Generated code

| Compiler | Output formats besides Run |
| --- | --- |
| Nim 1.6, 2.0, 2.2 | C, C++, JS |
| Nim 2.4 | C, C++, NIF, JS |
| Nimony | C, C++, LLVM IR, NIF, JS |

All generated formats use syntax highlighting, including in **Diff**. To compare
two C outputs, select **C** in both panes, choose **Generate all**, then **Diff**.
**Copy** copies just the generated text, without diagnostics or diff markers.
The file size limit is 2 MiB per pane. Generation still evaluates compile-time
code such as Nim `static` blocks, but never runs the generated program.

- **C**, **C++** and **LLVM IR** show the translation unit for `main.nim`, not
  the runtime, headers or other modules needed to link a standalone program.
  They use the playground's 32-bit target. Nim uses the selected backend's
  normal settings, not the WASI-specific options for **Run**;
  Nimony uses `lengc` after lowering and dead-code elimination. The playground
  displays these files as emitted, without invoking a native compiler. In
  particular, Nimony's experimental C++ output may not compile as-is.
- **NIF** shows Nim 2.4's `nim nif` output or Nimony's semantically checked
  `.s.nif`, before lowering. These are different compiler representations.
  **Download NIF** saves the original bytes, preserving embedded index offsets.
  If a file is not valid UTF-8, the pane shows an escaped preview (`\xFF` for
  a byte, `\\` for a backslash). Copy is disabled for these previews, and Diff
  only compares them with other escaped previews.
- **JS** shows the JavaScript output for the whole program. Nim uses its JS
  target; Nimony uses `jorogumo` in browser mode with the standalone library.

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

- **Nim** in Run mode executes WebAssembly, not NimScript. `src/webnim.nim` uses the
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
  std/syncio` for `echo` in Nimony; shared examples import it conditionally.
  Only standard modules prebuilt in `IMPORTS` and their dependencies are
  available. No package installation, native FFI,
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
