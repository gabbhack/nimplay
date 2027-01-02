# NimPlay

Run Nim and Nimony in your browser. Compare output and generated code across
compiler versions. NimPlay was inspired by [PMunch's Nim Playground](https://github.com/PMunch/nim-playground-frontend/).

[Open NimPlay](https://nimplay.eu.org/), choose **Examples → Linux · Paint**
and press **Run** to draw next to the code that creates the canvas.

![The NimPlay editor and a running SDL2 Paint window with smiling clouds drawn under a rainbow](screenshots/playground.png)

The site is static: a compiler download contains no user code. The program and
its output stay on the device. **Share** puts every project file, the selected
package names, requested versions and resolved revisions, inputs, flags, compilers
and formats (including per-pane Linux settings) in the URL fragment.
Anyone with the link can read them. Editing, **Share**, **Projects** and local
**Commands** become available once the initial project is restored, even if the
compiler catalog cannot load. Opening a link
in the same tab asks before discarding edits to files, flags, inputs, package
selections, pins or pane settings. Reverting those edits clears the prompt.

## Using the playground

- Select a compiler version and an output format in each pane. **Run** (the
  default) executes the program. Nim runs on WASI by default; select
  [Linux ARM64](#linux-arm64-experimental) to use the Linux guest instead.
  Choose a [code format](#generated-code) to
  compile without running it. **Compare** adds a pane (up to six). Use
  **Duplicate pane** to keep the same version, format, runtime and flag settings.
  Each pane can be stopped independently, even during a shared download.
  Switching compilers keeps the selected output format. If the compiler or
  format is unavailable, choose a supported one in that pane or remove the
  pane before starting a batch.
- Ctrl/Cmd+Enter or the main button processes the same snapshot in every pane,
  using each pane's selection. Individual and batch jobs share one queue per
  tab. Two jobs can proceed at once, or just one if the browser reports at most
  4 GiB of RAM, a mobile device or a coarse primary pointer. Queued jobs can
  be stopped before they download.
- **Diff** compares stdout or generated code line by line against the first
  pane. Only results for the same source revision and format are compared.
  Myers diff aligns inserted lines and marks removals in red on the first pane
  and additions in green on the other panes. Jump to the next change, sync
  scrolling, hide unchanged lines, or ignore whitespace and compiler headers.
  Compiler messages and stderr are excluded. Diff labels missing and changed
  empty lines and reports when either output exceeds 4,096 lines. **Copy output**
  copies the original output without diff annotations. Editing the source or
  applying different compiler flags marks old results as outdated.
- Compiler binaries are downloaded on use or install. **Compilers**
  lists the installed packages, actual download progress, and removal controls.
  Sizes and progress count package bytes before HTTP compression, not network
  traffic. WASI Run, WASM, WAT and full Nim installs add a shared ~25 MB
  Clang/LLD toolchain. The last Nim installation owns its removal. Linux Run
  needs only the Nim frontend and the selected Linux layers. The Nim version
  row may say **Partial** if the WASI toolchain is missing; the Run button
  counts only what this project needs. Linux layers have their own removal
  controls and stay cached across Nim versions. Generating C, C++, JS or NIF
  and Nim Check only download the Nim frontend. Nimony remains independent.
  Nim only fetches the library index on **Download**, **Verify** or
  **Browse standard library → Load sources**. After **Run**, the compiler
  may show **Partial · Library index missing** and still run offline.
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
  diagnostic to open the corresponding file at its location. For runtime errors in the
  standard library, NimPlay uses the innermost valid project stack frame if
  there is no direct location. Native stack frames usually identify a line,
  not a column. Errors without a user location remain plain text.
  Tab accepts a completion, Enter inserts a newline and Ctrl+Space requests
  suggestions for the current word. Suggestions use Nim keywords and words
  in the file, not a language server. Errors are
  collected on run, not on each edit. Use **Examples → Fix a typo** to try a
  compiler-suggested replacement.

## Development compilers

The **Development** group offers **Nim devel** and **Nimony HEAD** alongside
the stable releases. The version and short commit in each development pane
link to the exact upstream source. Nim devel follows the newest stable release
in **Find regression**. New Nimony panes default to **6.0.0**. Projects and
links that select **0.6.5** continue to use that build.

When the catalog advances, the pane shows both the saved and current revisions.
Duplicating a pane, saving a draft, exporting a project or sharing it preserves
the requested revision until you switch compilers. **Run** uses the current
catalog build and leaves the saved revision intact. Use the saved commit to
rebuild a historical version locally.

## Workspace tools

Open **Commands** with Ctrl/Cmd+K. Type part of a command name, move with
the arrow keys and press Enter. Escape closes the list. Use **Switch to light
theme** or **Switch to dark theme** to save a color preference on this device.

- **Go to definition** (F12) follows module names, aliases, includes and
  exported declarations in directly imported project files. Choose among
  ambiguous results. This is a lexical lookup. It cannot resolve overloads by
  type or expand macros. No code runs during navigation.
- **Module dependency graph** shows project imports and includes in all
  conditional branches. Select a module to open it.
- **Browse standard library** starts with the first pane's compiler. Select
  a release, click **Load sources**, then filter by module name. F12 on a
  `std/` import opens this browser with a filter. It reads the selected
  library from the verified compiler files, without installing the C toolchain.

### Offline use

On HTTPS or localhost, open **Compilers → Enable offline** to save the app
and its current catalog. Download each compiler you intend to run and install
any required packages before disconnecting. Use the formatter once online
to cache it. An installable app can also be added to the home screen in
supporting browsers. Close other NimPlay tabs to let an updated copy activate.
An update or rollback can change individual compiler or SDK files. If a run
needs new files while offline, reconnect and choose **Run** again. NimPlay
checks cached files and downloads only missing or damaged components.
Disabling offline mode removes the saved app and keeps the compiler cache.
Browser storage limits and eviction still apply.

### Embedding a runnable example

Choose **Copy embed code** from Commands and paste the iframe into your page.
It uses the current theme and a shared project. Anyone who can read the HTML
can read that project. An embedded editor does not restore or autosave drafts.
The reader chooses when to run the example or download a third-party package.
Select the Nim logo to open the current edited example in a full playground.
The query options are `?embed=1&theme=light` or `?embed=1&theme=dark`. Keep
the project fragment after the query.

### Headless SDK for blogs and sites

Use the [Headless SDK](SDK.md) to run a single Nim file from your own controls.
Copy the complete script tag from a verified version. It includes the Subresource
Integrity hash. No iframe, application server or package manager is required.
A click on your Run button downloads the pinned WASI compiler. Compilation,
stdin and output stay in the browser. The SDK and editor have separate releases.

The SDK must be built or obtained from a signed release. The editor deployment
does not publish an SDK automatically. See [building and verifying the SDK](SDK.md#build-and-test).

## Working with Nim projects

`main.nim` is always the entry point, regardless of which tab is open. Use
**+** next to it to add a module. The lowercase `.nim` suffix is added if omitted.
Module names can include directories, e.g. `lib/message.nim`. Each tab has
its own cursor and undo history. Rename or delete an extra file from its tab;
update any imports yourself. At six files the tabs become a collapsible
tree of folders and files. Quick examples replace only `main.nim`.

Try these three files in a Nim pane and a Nimony pane. **Run all** should print
`Hello, Nim` in both. Nimony needs `std/syncio` for `echo`.

```nim
# main.nim
when defined(nimony): import std/syncio
import lib/message
echo greeting()
```

```nim
# words.nim
const who* = "Nim"
```

```nim
# lib/message.nim
import words
proc greeting*(): string = "Hello, " & who
```

- **Run** and **Generate** use one snapshot of all files and packages, even
  for queued panes. Changing any module marks earlier results outdated.
  The editor supports up to 64 `.nim` files with simple relative module paths.
- **Projects** saves a local draft by default. Turning off autosave disables
  automatic saving and restoration across tabs. Older drafts remain in the list until
  deleted. Back, Forward and Reload restore each history entry’s own draft.
  Opening the same shared link in a new tab starts with the shared code.
  Save a named copy to keep a snapshot. All local copies depend on browser storage.
- Drop a folder or ZIP with `main.nim` at its root, or open it in **Projects**.
  Only UTF-8 Nim sources and `nimplay.json` are read. ZIPs can have a single
  enclosing folder. Imports allow 4,096 entries, 8 MiB of sources and 4 MiB of settings.
  **Export ZIP** includes those sources, a starter `.nimble` manifest and
  `nimplay.json` with settings and package revisions. **Export JSON** includes
  the source in one portable project file. Use JSON if a source contains an
  unpaired surrogate. ZIP export stops to avoid replacing it with U+FFFD.
  Neither export includes installed third-party code. ZIP or JSON imports
  are limited to 16 MiB.
- **Share** copies the shortest available link. Compact links (`#c=1.`) use
  a binary project format and DEFLATE with a fixed 32 KiB dictionary trained
  on the Nim standard library. The dictionary ships with the offline app.
  NimPlay waits up to 10 seconds for the codec to load. If loading fails or
  times out, **Share** copies a compatible link when one fits. When opening
  a compact link, NimPlay keeps the URL and restores a valid draft for that
  history entry if available. Otherwise, **Reload to retry** asks before
  discarding any edits.
  Existing `#b=` and gzip `#z=` links still open. Hold **Shift** while clicking
  **Share** for someone using an older offline version of NimPlay. The URL
  limit is 1.9 million characters. The 8 MiB expanded payload limit applies
  separately to the binary and gzip formats.
  Files, inputs and package requests are validated before replacing the editor.
  No compiler, registry or package request contains user code.

### Third-party packages

Open **Packages**, search [nim-lang/packages](https://github.com/nim-lang/packages)
by name, tag or description, then click **Download**. Nim and Nimony panes share
the project's package selection and pinned revisions. Import the package from
a project file and use **Check** in each pane to verify the imports.

Nimony supports source packages that work with its standalone wasm32 target and
precompiled standard modules. Packages that need native libraries, external C
compilation or host plugins can download successfully but fail to compile in
Nimony. Other panes can still use the same installation.

Try **Examples → Nimony · A range from a package**. Open **Packages**, download
`nimvcl` if needed and choose **Run**. The lesson uses the same pinned revisions
of `nimvcl` and `sdl3` as the [message dialog][nimvcl-demo]. Its range logic
comes from `pkg/nimvcl/controls/rangevalue`. Setting the position to 150 in
the range 0–100 prints `100`.

To try `bigints` with Nim, download the package and select **Examples → Big
integers (Nim package)** or enter this program in a Nim pane.

```nim
import pkg/bigints
echo initBigInt(2).pow(100)
```

- Ordinary imports prefer project files over installed packages, even from
  nested modules. Use `import pkg/name` to select the package explicitly.
  A missing package is an import error, not a local fallback.
  In Nimony, `std/name` uses the bundled library. If two packages provide the
  same module path, Nimony lists the conflicting files. Choose a unique path
  or remove one of the packages.
- Opening **Packages** fetches the registry. Search stays local. Neither
  running an `import` nor opening a share link downloads third-party code.
  Open **Packages** to download missing packages, then choose **Run**.
- Nim Directory and other sites can link to `#b=<base64url UTF-8 main.nim>&p=jsony@1.1.5,bigints`.
  Use the registry name and optionally `@` followed by the exact Git tag
  (such as `1.1.5` or `v2.0.0-rc.1`) or a full lowercase commit SHA.
  A selection also applies when another package requires that dependency.
  Links with packages default to Nim unless a compiler is specified with `v`.
- The cache holds one version per package. A different version stays out of
  the project until you choose **Replace**. **Share** and exported projects keep
  requested versions even before download. Unversioned names use the cached
  copy if available, otherwise the default branch.
- After download, NimPlay records the exact source trees of direct and
  transitive dependencies. A saved tree takes precedence over a requested tag
  even if the tag moves. The ZIP includes these pins in `nimplay.json` and
  writes requested tags and commits as Nimble dependencies like `jsony#1.1.5`.
- Install only packages you trust. NimPlay caches immutable GitHub tree listings.
  If GitHub rate-limits its API, HTTPS and localhost can use jsDelivr's file
  listing, including for a specific commit or tag. Files for an explicit ref
  still come from that exact GitHub ref, **never** the default branch. Each
  file must match the listing's SHA-256. If no exact listing is available,
  check the quota and retry time in **Packages**. jsDelivr has a separate
  repository size limit, so some packages still need GitHub. CDN pins for the default
  branch and tags detect changes to the listing. Old source-only CDN pins
  cannot silently acquire new resources.
- NimPlay reads literal top-level `srcDir`, `requires` and `installExt`
  declarations in `.nimble` files. It does not execute Nimble, tasks or build
  hooks. NimPlay skips the compiler requirement `nim`. In `requires`,
  `nimony` names a registry package. To use the Nimony compiler, select it
  in a pane. Dependencies can be registry names or `https://github.com/owner/repo`
  URLs. A repository outside the registry needs confirmation and cannot
  replace a registered name. NimPlay rejects backslashes in `requires`
  strings and dependencies with a `#ref` or `@ref` before downloading an
  incorrect revision. Conditional dependencies, version solving and
  non-GitHub hosts are not supported.
- Nim can use `.nim` modules and resources under the source directory,
  including binary files for `staticRead`. A literal `installExt`
  selects extra extensions. Without it, NimPlay includes `.h`, `.inc`, `.c`,
  `.ttf`, `.otf`, `.z`, `.bin`, `.dat`, `.png`, `.jpg`, `.jpeg`, `.svg`,
  `.txt` and `.json`. These are **not** installed as runtime data files.
  Resource paths preserve case and can include spaces and Unicode letters.
  Use a package-relative path (e.g. `currentSourcePath.parentDir / "lib.h"`)
  for C headers. Both targets accept `.h` and `.inc` in any case. Linux
  compiles only lowercase `.c` units selected by Nim's `{.compile.}` and
  preserves neighboring C files for textual includes. Keep TinyCC paths within
  1,023 UTF-8 bytes including `/packages/<name>/`. Linux rejects longer selected
  C paths and ambiguous includes that would open a different file after truncation.
  If an older Nim bridge cannot report selected C files, NimPlay warns that
  `{.compile.}` may be skipped. Rebuild the compiler or choose a newer build.
  The package list
  explains skipped paths and unsupported extensions such as `.C`. Custom
  compiler options and linker directives aren't forwarded.
  Reinstall packages cached before resource support to fetch missing assets.
- **Cancel** discards unfinished downloads. Complete installations are cached
  in IndexedDB if available, or kept in memory for this tab. **Remove** also
  removes dependencies unless the project explicitly selects them or another
  package still needs them. Installs that depend on tab-only sources stay in the
  same tab. Each write uses the latest cache shared across tabs.
  Packages with legacy names over 128 characters and their dependents stay
  cached for older releases. Other packages remain available. If a record is
  invalid or a dependency is missing, **Packages** explains why writes are
  blocked. Restore the cache and reload to resume changes.
  If removal fails, use **Retry removal**. The package stays installed until
  the change is saved. To update a package, remove and download it again.
  The combined limit is 128 packages, 4,096 files and 64 MiB total. If a recipient's cached
  dependencies and unresolved pins exceed the package limit, the project
  keeps its original pins and pauses package use. Choose **Omit** to narrow
  the selection without uninstalling anything.

## Examples and compiler flags

**Examples → Tutorials** loads a complete project with suggested compilers,
flags and dependencies. Read the **Lesson** for an explanation, expected output
and a challenge. The **Nim vs Nimony** series compares language behavior side
by side. Project lessons ask before discarding edits. Their Markdown supports
paragraphs, inline code and bold text. Add examples under `web/src/examples/`
and list them in `web/src/examples/index.ts`.

Try **Examples → Cellular automaton**, then set `-d:rule=90` in **Flags** and
run again to see a different pattern. Other shared examples include an ASCII
Mandelbrot set, edit distance and a program that prints the compiler settings.
The **Nimony only** examples demonstrate sum types and pattern matching,
`ErrorCode`, overflow detection and nullable references. **Nim only** includes
JSON, big integers and a call to WASI libc's `qsort` with a Nim callback. Engine-specific
examples temporarily select compatible panes. The WASI example switches JS
panes to **Run** because JavaScript cannot call WASI libc. Pick a shared example
to restore your previous comparison, unless you changed the panes yourself.

The editor's **Flags** apply to every inheriting pane. Open the **Flags**
button beside a pane's format to append options, or clear **Inherit global
flags first** for an independent configuration. Share keeps the order,
duplicates, local options and inheritance settings. Choose a
preset or enter space-separated options (up to 512 characters). **Default**
clears the field. Later options override earlier ones, so `-d:release --opt:size`
keeps the `release` symbol but optimizes for size.

[Start with one Nim 2.4.4 pane](https://nimplay.eu.org/#v=2.4.4) to reproduce the comparison below.
Choose **Examples → Compiler flags**, open **Lesson**, then select **Duplicate pane**.
In the second pane, open **Flags**, enter `-d:release -d:pilot=Ada` and click **Apply**.
Select **Run all** (**Download & run** on first use), then **Diff**.

![Diff highlights the changed pilot, release setting and optimization in two Nim 2.4.4 runs](screenshots/compare.png)

| Option | Effect |
| --- | --- |
| `-d:name`, `-d:name=value` (also `--define:`) | Set a conditional symbol or override a compile-time value, e.g. `-d:pilot=Ada`. Values can contain letters, digits, `_`, `+`, `-` and `.`. |
| `--opt:none`, `--opt:speed`, `--opt:size` | In Nim **Run**, select Clang `-O0` (default), `-O3` or `-Os`. Nimony uses the same `shoggoth opt` pass for speed and size after dead-code elimination. |
| `-d:release` | Define `release` and select speed optimization. |
| `-d:quick` | Nim disables runtime checks without enabling optimization. Nimony treats `quick` as an ordinary symbol. |
| `-d:danger` | Define `danger`, select speed optimization and disable runtime checks. Nim also defines `release`; Nimony does not. |
| `--checks:on/off`, `--boundChecks:on/off` | Toggle runtime checks or just bounds checking. Nimony supports bounds and range checks. |

Nim passes these settings to the selected backend even when generating code
without Clang. Nimony's definitions and check settings apply to project and
package modules. The standard library is precompiled. NIF output precedes optimization.
Optimizing can take longer to compile. The playground does not forward arbitrary
options or pragmas to Clang or the linker.

## Finding a regression

Choose **Find regression** in Output, select an inclusive Nim version range and
check the estimated download before starting. The scan freezes the project,
input cases, installed dependencies and the effective flags of the first Nim
pane. With only Nimony open it uses global flags. **Nim Check** stops after
semantic analysis. **Compilation** builds, links and validates the WASM module
without starting it, catching errors such as a missing external symbol.
**Exit code** and **stdout** run the program and compare each case
separately. A failed compilation, a WebAssembly trap and a nonzero program
exit are distinct outcomes. Non-UTF-8 stdout is shown as escaped bytes.

A **Linear scan** compares every release with the oldest and highlights the
first change, even if a later release recovers. Use **Binary search** only
when the change is monotone. It probes the endpoints and narrows the interval,
so it can miss a change that was later reverted. **Copy GitHub issue** copies
Markdown with the project, results, flags and a NimPlay link to the clipboard.
Review it before posting. NimPlay never submits the issue.

## Inspecting a program

- **Check** stops after semantic analysis in Nim and Nimony. It runs no
  user executable. In Nim, it defines `nimcheck`. It cannot catch link errors.
- **AST** parses `main.nim` without resolving imports or evaluating macros.
  **Typed AST** shows the main module after semantic analysis, including
  resolved symbols and types.
- For **Expand Macro** or **Expand ARC**, enter the unqualified name as
  declared, for example `twice` or `showCopy`. Call it in the source.
  Nim reports macro expansions or the procedure after ARC lowering, including
  inserted copies and destruction. These views use the selected Nim version
  and flags. Compiler diagnostics and compile-time output stay separate.
- **Shift+Alt+F** formats the active file with nimpretty 2.4.4 (two spaces,
  80 columns). Undo with Ctrl/Cmd+Z. The formatter requires HTTPS or localhost.
  Its files can be reused offline after the first successful load.

### WASM and input

**Run** (except Linux), **WASM** and **WAT** show the executable size and compilation time,
excluding downloads. Select the size to inspect imports and exports.
**Download WASM** saves the exact linked module. Choose **WASM** to build
without starting the program. **WAT** also disassembles the module with the
bundled WebAssembly Binary Toolkit. Nim uses WASI for both build-only modes.
Nimony modules require the host imports shown in the inspector.

**Input** supplies stdin for Nim. In **Test cases**, enter up to 16 inputs and
their expected outputs (16,384 characters per field). One compilation serves all
cases. Each starts in a fresh instance. A pass requires exit code zero and
matching stdout, ignoring CRLF differences and one final newline. Run time covers
all cases together. Nimony has no stdin support. Input and expectations travel
with the Share link.

![Three stdin test cases for a Nim procedure that turns names into initials, with expected and actual output](screenshots/test-cases.png)

### Linux ARM64 (experimental)

In a Nim **Run** pane, change **WASI** to **Linux ARM64**. Try **Examples →
WASI vs Linux · Native integers** to run the same source with both targets,
or **Linux · SDL2 window** to interact with a software-rendered window.
With **SDL2 / SDL3 / X11** enabled, interactive programs have no execution time limit.
Click the canvas for keyboard and pointer input; Tab leaves it. Use **Stop**
to terminate the worker and release its run slot, even if the program stops
responding. Opening a link does not execute the program or install the guest.

Under **Examples → Linux ARM64 · full projects**, choose **Linux · Paint**
then press **Run**. Drag to draw, right-drag to erase, or pick a new brush.
Try adding a ball in **Bouncing Balls**, stepping a pattern in **Game of Life**,
computing `7 * 6` in **Calculator** or clicking to zoom in **Mandelbrot**.
The fractal splits its rows between two Nim threads, using two virtual CPUs
when available and one otherwise.

![SDL2 output from Paint, Mandelbrot, Bouncing Balls, Game of Life and Calculator](screenshots/linux-examples.png)

These five projects select Linux and SDL2 automatically. Edit the example in
`main.nim` or its drawing and input routines in `studio.nim`. Press **Esc**
in the display to exit normally and keep the final drawing visible. **Stop**
interrupts the program and clears the display. Run again to start over.

| Linux option | Extra download, excluding Nim | What it enables |
| --- | ---: | --- |
| 1 CPU (default) | ~5.1 MB | Linux, BusyBox, musl, TinyCC, temporary files, processes and loopback sockets |
| 1 CPU · Threads | none | Nim threads with emulated TLS, time-sliced on one CPU |
| 2 CPUs · Threads | ~1.0 MB | Two virtual CPUs; occupies the whole tab's run queue |
| SDL2 / SDL3 / X11 | ~6.4 MB | 800×450 software display, SDL2, SDL3, SDL3_ttf, SDL3_image, Xwayland and wland |
| ALSA audio | ~0.4 MB | Guest playback through Web Audio, no microphone |

- Linux requires WebAssembly JSPI (`Suspending` and `promising`). An unsupported
  configuration reports an error instead of silently running a different target.
  Existing links without a runtime keep using WASI. Other output formats and
  the regression scanner keep their original targets.
- Both threaded modes require Nim 2.4 or newer. Two CPUs also require
  `SharedArrayBuffer` and a cross-origin isolated page. To enable them on a
  compatible host, serve `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. This is not required for
  separate panes to run in parallel or for one-CPU guests.
- The Linux target is 64-bit, not wasm32. It can change overflow, pointer
  sizes and conditional compilation. TinyCC is not an optimizing replacement
  for Clang. Use WASI for compute-heavy workloads and WebAssembly inspection.
  Neither the browser's network nor the host filesystem is attached to the
  guest. `127.0.0.1` refers to this run, not the user's computer or another pane.
- Extra packages are runtime libraries, not arbitrary desktop development kits.
  Use `dynlib` with installed sonames such as `libSDL2-2.0.so.0`, `libSDL3.so.0`,
  `libSDL3_ttf.so.0`, `libSDL3_image.so.0` and `libasound.so.2`. SDL3_ttf uses
  FreeType without HarfBuzz; SDL3_image supports loading PNG, JPEG and BMP.
  There is no guest package manager, external TCP relay, GPU acceleration,
  C++ linking or support for arbitrary compiler or linker flags.

### Desktop GUI packages

Both examples use Nim 2.4.4 with **Linux ARM64** and **SDL2 / SDL3 / X11**.
The links include the source, package revisions and runtime settings.

#### nimvcl: message dialog

[Open the nimvcl project][nimvcl-demo] and choose **Packages → nimvcl → Download**.
This also installs `sdl3`. Click **Run**, then **OK** at the bottom of the form
to open the **Hello** dialog.

```nim
import nimvcl

form MainForm:
  caption = "Demo"; width = 400; height = 300
  Button okBtn:
    caption = "&OK"; align = alBottom
    onClick = proc(sender: Control) = showMessage("Hello")

when isMainModule:
  Application.run(newMainForm())
```

![NimPlay showing the nimvcl source beside a running form and its Hello dialog](screenshots/nimvcl.png)

#### retroui: greeting form

[Open the retroui project][retroui-demo] and choose **Packages → retroui → Download**.
Click **Run**, then **Greet** to see **Hello, World!** Change the name and click
**Greet** again to update the greeting.

![NimPlay showing the retroui source beside a form with World in the name field and Hello, World! below the buttons](screenshots/retroui.png)

The retroui link selects **1 CPU · Threads** and sets **Flags** to
`-d:retroNoSimd -d:retroLean -d:release`. This uses the library's lightweight
build without SIMD intrinsics that TinyCC cannot compile.

Other GUI packages may need native libraries the guest doesn't provide.
For instance, `nimx` installs, but this guest has no OpenGL renderer.

[nimvcl-demo]: https://nimplay.eu.org/#b=aW1wb3J0IG5pbXZjbAoKZm9ybSBNYWluRm9ybToKICBjYXB0aW9uID0gIkRlbW8iOyB3aWR0aCA9IDQwMDsgaGVpZ2h0ID0gMzAwCiAgQnV0dG9uIG9rQnRuOgogICAgY2FwdGlvbiA9ICImT0siOyBhbGlnbiA9IGFsQm90dG9tCiAgICBvbkNsaWNrID0gcHJvYyhzZW5kZXI6IENvbnRyb2wpID0gc2hvd01lc3NhZ2UoIkhlbGxvIikKCndoZW4gaXNNYWluTW9kdWxlOgogIEFwcGxpY2F0aW9uLnJ1bihuZXdNYWluRm9ybSgpKQo&p=nimvcl@834e15fe607f00aaf1a34b13fd0e6dbb7735ba0b&v=2.4.4&o=W3sibGludXgiOnsibW9kZSI6InNpbmdsZSIsImRpc3BsYXkiOnRydWUsImF1ZGlvIjpmYWxzZX19XQ&r=eyJuaW12Y2wiOiI4MzRlMTVmZTYwN2YwMGFhZjFhMzRiMTNmZDBlNmRiYjc3MzViYTBiIiwic2RsMyI6IjMyMTEyYjk0Nzg2YTAxMzBlOTcyNmEwOTk2OTZlYWVhYTM1YmMxMWUifQ
[retroui-demo]: https://nimplay.eu.org/#b=aW1wb3J0IHJldHJvdWkKCnZhciBuYW1lID0gIldvcmxkIgp2YXIgZ3JlZXRpbmcgPSAiIgoKYXBwICJIZWxsbyIsIDMyMCwgMTIwOgogIHJvdyhbNTAsIC0xXSk6CiAgICBsYWJlbCAiJk5hbWU6IgogICAgZWRpdCBuYW1lCiAgcm93OgogICAgaWYgYnV0dG9uKCImR3JlZXQiLCBpc0RlZmF1bHQgPSB0cnVlKToKICAgICAgZ3JlZXRpbmcgPSAiSGVsbG8sICIgJiBuYW1lICYgIiEiCiAgICBpZiBidXR0b24oIkUmeGl0Iik6IHF1aXRBcHAoKQogIGxhYmVsIGdyZWV0aW5n&p=retroui@f104469e3e7c943e5739cf8c94909fe719338ee6&v=2.4.4&o=W3sibGludXgiOnsibW9kZSI6InRocmVhZHMiLCJkaXNwbGF5Ijp0cnVlLCJhdWRpbyI6ZmFsc2V9fV0&flags=-d%3AretroNoSimd%20-d%3AretroLean%20-d%3Arelease&r=eyJyZXRyb3VpIjoiZjEwNDQ2OWUzZTdjOTQzZTU3MzljZjhjOTQ5MDlmZTcxOTMzOGVlNiJ9

## Generated code

| Compiler | Generated source and intermediate formats |
| --- | --- |
| Nim 1.6, 2.0, 2.2 | C, C++, JS |
| Nim 2.4 and devel | C, C++, NIF, JS |
| Nimony | C, C++, LLVM IR, NIF, JS |

Generated code uses syntax highlighting, including in **Diff**. To compare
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
with compiler sources, Python 3.10+, `curl` and [Emscripten 4.0.22](https://emscripten.org/docs/getting_started/downloads.html)
(`emcc` on PATH). The catalog build uses Node 24.20.0 and npm 11.19.0 for the pinned
Clang/LLD binaries, WASI shim, WABT, unkernel, wland and bundler. For the
Linux SDK install GNU tar, `readelf`, `bsdtar` and native Clang/LLD (on Ubuntu:
`sudo apt-get install binutils libarchive-tools clang lld`). The first build downloads the
ARM64 packages in `tools/linux.sha256` and the upstream archives for license
notices and corresponding source (~310 MiB, cached in `build/linux/sources`).
These checksummed archives are build inputs, not browser runtime downloads.
The catalog warns about older Nim frontend builds missing the current
`bridgeVersion` or `packageC` capability. Rebuild the listed compilers to
enable package C compilation.
Building Nimony also needs `tar`, a native C compiler and Nim 2.4.4. Rebuild
older single-file Nimony toolchains to enable project and package imports.

```sh
npm ci --include=dev --ignore-scripts --no-audit
npm audit signatures
npm audit --include=dev --audit-level=high
python3 tools/build.py nim      # or: nimble wasm
python3 tools/build.py nimony   # or: nimble nimony
python3 tools/formatter.py      # full Nim 2.4.4 distribution
npm run build
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open <http://127.0.0.1:8000/>. Either compiler can be built independently.
Rebuild old Nim packages to generate `stdlib.json`. Its offsets are checked against
`nim.data` before the library browser can use the index.
Switch the `nim` on PATH and repeat the Nim build to add a version. Each
build writes `public/compilers/<id>/package.json` and updates the catalog. To
refresh the catalog after changing packages or when migrating a local catalog
that still links to `linux/sources/`, run `python3 tools/build.py index`.
Run `npm run build` after updating the frontend or catalog. Use `nimble frontend`
to build both the catalog and the static site. Vite builds the HTML, Svelte app and classic workers.
The site step adds compiler assets, licenses and links to the corresponding
Linux source release, then builds `dist/sw.js` from the final file digests.
Deploy the entire `dist/` directory. Serve `.js` as JavaScript and enable HTTP compression for
`.js`, `.wasm` and `.data`. Serve all `.gz` files **without** the
`Content-Encoding: gzip` header. The worker uses `DecompressionStream`.

`tools/nim.sha256` pins the official Linux x64 distributions by checksum and
exact [GitHub release](https://github.com/nim-lang/nightlies/releases) path
for each stable Nim tag. If GitHub is unavailable, the build tries the same
archive on `nim-lang.org`. On Linux, `tools/build-series.sh 2.4`
builds the whole series. Other choices include `1.6`, `2.0`, `2.2`, `nimony`
and `formatter`. The formatter is built separately using Nim 2.4.4.
CI splits each of the three longest series into three jobs.
Use `NIM_PART=1 tools/build-series.sh 2.2 --list` to see the first job's pins,
then replace `--list` with `--no-index` to run it. Cached distribution archives
in `build/` are verified against the pins before extraction.

CI assembles the shared files once with `tools/build-pinned.sh index`, builds one site
and tests the combined catalog before deploying `master` to Cloudflare Workers Static Assets.
Generated files under `build/`, `public/compilers/` and `dist/` are ignored.
The compiler download is not part of the initial page load.

`python3 tools/build.py nimony` builds every entry in `tools/nimony.sha256`.
Each line pins the SHA-256 of the GitHub codeload archive, the full commit
and the version reported by the compiler. Keep older entries for shared links.
The daily build lists newer `vMAJOR.MINOR.PATCH` tags in the GitHub Actions
summary for review. Adding a pin requires a change to the repository.

### Reproducing compiler downloads

For release builds use Docker on Linux x86-64. With rootless Podman as
`docker`, export `PODMAN_USERNS=keep-id` first. Start from a clean checkout
with the site prerequisites above. The pinned image supplies Emscripten,
Python and the native compiler for the bridges. Each build sees the same
absolute paths. `SOURCE_DATE_EPOCH` comes from the date in the selected Nim
distribution pin, including the bootstrap distribution for Nimony and nimpretty.

```sh
for series in 1.6 2.0 2.2 2.4 nimony formatter index; do
  tools/build-pinned.sh "$series" || exit 1
done
npm run build
diff -u tools/compilers.sha256 build/compilers.sha256
```

To reproduce a single shard, set `NIM_PART` as above. Different shards may
run in parallel in the same checkout. Each uses private build storage at
the same container path. Run `index` once after all shards finish. It adds
Clang, LLD and archive tools from a dated Ubuntu snapshot to the pinned
image. This also fixes the Python and gzip versions for Linux and the BusyBox
recipe. A local `python3 tools/build.py index` uses the host tools and can
produce different bytes.

The complete comparison requires every stable release and the formatter.
CI checks the bytes even on a compiler cache hit. Review any change to an
existing digest against its inputs. For an intentional change, repeat the
clean build and commit the reviewed checksums with the input changes.
Keep generated binaries out of Git.

The checksum list covers stable Nim and Nimony, WASI, nimpretty, all Linux
layers and the manifest that determines the Linux source release tag.
Development snapshots follow their resolved revisions and use the same
content-addressed URLs and runtime checks without a permanent checksum pin.

### Cloudflare deployment

The [Build workflow](.github/workflows/build.yml) uploads `dist/` once as the
`site` artifact. After the browser, SDK and advisory checks pass on `master`,
CI publishes or verifies the Linux sources on GitHub, then deploys the tested site
with [Wrangler](wrangler.toml). Pull requests and SDK release builds publish neither.
Only the Linux source job has repository write access. No build output is committed.

The editor and standalone SDK use the same `artifacts/sha256/<digest>/<name>`
paths. The site build verifies size and SHA-256 before moving each component
to its immutable URL. Identical components share one file. Cloudflare serves
matching static assets directly. `_headers` allows one year of browser caching
for those URLs. The catalog, HTML and service worker still revalidate.
Requests without a matching asset invoke `src/not-found.js`. For old editor
tabs it redirects `compilers/<folder>/<name>?v=<digest>` to the exact digest.
A removed component returns 404. Neither redirects nor misses are cached.
These requests count towards Worker invocations.

Keep the SDK release host separate. The editor ships only the current catalog
and retains the original offline cache keys across updates. A signed SDK
release still needs every path it references on its own host.

Wrangler has a separate lock in `.github/wrangler/`. To test the built site locally,
run `bash .github/wrangler/install.sh` from the repository root, followed by
`.github/wrangler/node_modules/.bin/wrangler dev --local`. Use `deploy --dry-run`
in place of `dev --local` to check the deployment without publishing.

1. Create the `nimplay` Worker in the target account with a workers.dev subdomain.
   Set the repository Actions secrets `CLOUDFLARE_ACCOUNT_ID` and
   `CLOUDFLARE_API_TOKEN` before merging. Grant the token the
   [Editor role for that Worker](https://developers.cloudflare.com/workers/authorization/workers/).
   Creating the Worker through CI instead requires product-level Admin access.
2. On the first deployment, open the workers.dev URL and check Run, Linux
   source links, embedding and an offline reload. Keep `_redirects` in the artifact.
   The root serves `index.html` internally, and the offline installer needs a direct
   200 response for `/index.html`.
3. Move `nimplay.eu.org` to the Worker's **Settings → Domains & Routes → Custom Domain**
   in its Cloudflare zone. Remove any conflicting DNS records at cutover. Keep
   the hostname so existing links, drafts and browser caches survive the move.
   Disable GitHub Pages after verifying the custom domain.
4. On the proxied domain add a [Compression Rule](https://developers.cloudflare.com/rules/compression-rules/)
   for `http.request.uri.path.extension eq "data"`. Enable Zstandard with browser
   fallback. Check the transferred sizes of `nim.data` and `nim.wasm` with an empty
   browser cache. Keep `.gz` payloads intact and disable any automatic HTML or
   JavaScript injection that changes files checked by the offline installer.

### Upgrade and rollback

CI keeps production `site` artifacts for 30 days. The upgrade test downloads the
most recent successful `master` deployment. If lookup or download fails,
`tools/previous_site.py` restores the offline shell and Nim 2.4.4 from
`https://nimplay.eu.org/`. It verifies the service worker revision, shell file
hashes and compiler digests before running the same upgrade and rollback tests.

If the live site is unavailable too, serve a saved copy of the previous deployment
from a trusted HTTPS directory and set the repository Actions variable
`NIMPLAY_PREVIOUS_SITE_URL` to that directory. It must serve `sw.js` and the
original files without redirects. Clear the variable after recovery.

To repeat the test locally, use the run ID from the last successful `deploy` job.
Both sites need Nim 2.4.4 for offline runs and cache repair.

```sh
previous=$(mktemp -d)
gh run download "$RUN_ID" --name site --dir "$previous"
NIMPLAY_PREVIOUS_SITE="$previous" npm run test:upgrade
```

To roll back, restore the previous Worker version in Cloudflare's Deployments tab.
Keep the corresponding GitHub source release available. Verify the served HTML,
catalog and `sw.js` against the saved artifact. The next successful scheduled
deployment will publish `master` again.
Open offline tabs keep their current shell until they close. The next
visit activates the waiting release. Local projects and package caches retain
their existing storage formats.

### Building the development compilers

On Linux x64, with Docker and an authenticated GitHub CLI,
resolve the two revisions before building. Substitute a full commit ID for
either lookup to reproduce an older build.

```sh
export NIM_DEVEL_REVISION=$(gh api repos/nim-lang/Nim/commits/devel --jq .sha)
nimony_revision=$(gh api repos/nim-lang/nimony/commits/HEAD --jq .sha)
tools/build-pinned.sh devel
tools/build-pinned.sh nimony --revision "$nimony_revision"
python3 tools/build.py index
npm run build
```

GitHub Actions resolves the commits for every build, including a daily
refresh scheduled for 04:17 UTC. Each development package has its own cache
key containing the full revision. Only a successful build and browser test
run on `master` can replace the deployed site. An upstream change that breaks
a build leaves the previous deployment in place.

## Execution model

- **Nim + WASI** executes WebAssembly, not NimScript. `src/webnim.nim` uses the
  selected compiler's C backend and standard library in a worker. Clang compiles
  the generated C files, then `wasm-ld` links a WASI executable. `src/wasi.js`
  instantiates it separately from the compiler, with the supplied stdin, separate
  stdout and stderr, no environment variables and no filesystem access. Compile-time
  evaluation (macros and `static`) still works; its messages and diagnostics
  are not program stdout. The editor uses the compiler's UTF-8 byte columns.

  Nim targets `wasm32` with the Linux OS profile, ARC and threads off. For
  example, `echo hostCPU, " ", defined(c)` prints `wasm32 true`. Pointers,
  exceptions, destructors and `importc` calls into the bundled C library work.
  This is **not** a Linux host: APIs missing from WASI, native libraries,
  subprocesses and arbitrary compiler/linker flags are unsupported. Project
  files and package sources exist only in the compiler's virtual filesystem,
  not in the runtime. C and linker errors are shown in the output pane.

  Compiler downloads use [clang-wasm](https://www.npmjs.com/package/@live-codes/clang-wasm)
  and [browser_wasi_shim](https://www.npmjs.com/package/@bjorn3/browser_wasi_shim).
  `tools/wasi.py` packages only the required tools, headers, libraries and
  notices in `public/compilers/wasi/`. The version-specific compiler itself
  uses ARC from 1.6.12 onwards and a one-shot heap on older releases.
- **Nim + Linux** uses the same browser frontend to generate C for Linux
  ARM64 with ARC. The guest receives generated C, `nimbase.h` and installed
  package headers and C files. `src/linux.js` runs TinyCC and the resulting
  ELF in a fresh [unkernel](https://github.com/pithings/unkernel) guest in the
  compiler worker. It uses 96 MiB, or 256 MiB for C inputs over 8 MiB.
  Run deletes build inputs before starting the program. Each test case
  starts in a fresh guest with only the linked program copied over (up to 16 MiB).
  `src/display.js` connects an optional [wland](https://github.com/pithings/wland)
  compositor. Old versions assume TinyCC implies x86; only the temporary
  Linux copy of the atomics library is adjusted, not the downloaded sources.
  `tools/linux.py` assembles these layers without running the target binaries.
  **Compilers → Linux licenses and source** links to the generated notices and
  matching archives on GitHub Releases. CI stages the complete Linux tarball,
  unkernel and wland trees, Alpine recipes, patches and BusyBox, TinyCC and ALSA
  sources in `public/compilers/linux/sources/` as the separate `linux-sources`
  artifact. The release tag is `linux-sources-<SHA-256 of SHA256SUMS>`.
  Unchanged archives reuse the same release. If an upload is interrupted, CI
  resumes the draft, uploads missing or unfinished files and verifies GitHub's
  asset digests before publishing against the current build commit. Published
  releases are never overwritten.
  Keep these downloads available when redistributing the runtime. They are
  outside the site and offline shell. When changing APKs, update
  `tools/linux-sources.sha256` (SHA-256, origin@pkgver, Alpine
  v3.24 distfile, upstream notice paths). Check the source against the
  `APKBUILD` recorded by the APK and review corresponding-source requirements;
  update `tools/linux_notices.py` for changes to the hosted source set.
- **Nimony** is an experimental wasm32 target. `tools/nimony.py` pins the stable
  version and precompiles the standard modules listed in `IMPORTS` and their
  dependencies for the standalone target. Other standard library files may be
  visible in the source browser without being available for import.
  In the browser, `webparse` (Nifler) parses `main.nim`. As `nimsem` evaluates
  imports and includes, it requests the active files from the worker. The worker
  checks each dependency before resuming the importer. Cyclic module groups
  are unsupported.
  For **Run**, `shoggoth` lowers the modules and eliminates dead code before
  `jorogumo` emits WASM. The worker routes stdout and stderr separately.
  Native FFI and external commands are unavailable.
- Each run owns a new worker, heap and virtual filesystem. **Stop** terminates
  the worker. The default deadline is 30 seconds. Linux with **SDL2 / SDL3 / X11**
  has 30 seconds to compile and start Xwayland, or 120 seconds for projects
  with at least 4 MiB of packages. Once the display is ready,
  interactive runs (including plain stdin) continue until the program exits or
  you press **Stop**. In **Test cases** mode, all cases share a separate
  30-second execution deadline. Stdout and stderr share a 256 KiB limit,
  measured in UTF-8 bytes including newlines.
  A downloaded package is independent of a running instance.

### npm updates

Use exact direct versions. Before installing a proposed lock, run
`node tools/npm-policy.mjs origin/master` with the actual base branch and
`node --test tests/npm-policy.test.mjs`. CI checks the merge result using the
base branch's policy and compares releases with the merge base. Review workflow
and policy changes separately, including the first installation of the gate.
Keep repository permissions read-only outside deployment.

Dependabot checks weekly. Each new public release must be at least seven full
days old, even when a frozen lock lets `npm ci` install it. When changing npm,
recheck resolution with an old version, a one-day-old exact pin and a lock
already containing that pin. Test a conflicting peer too. An urgent fix requires
a separate maintainer-approved change to the trusted policy recording the
advisory, exact package, version, integrity and expiry. Review source and
regression results, then remove the exception. Never exempt a whole scope.

CI checks advisories on PRs and daily. High and critical findings block
deployment. Record a disposition for lower findings and retry inconclusive
registry checks. Signature verification covers installed packages and verifies
available attestations. Optional packages for other platforms may be absent.
The CycloneDX artifact named for the build SHA inventories the application lock.
The deployment CLI pins a patched `ws` for Miniflare in its own lock. Compiler
and SDK archives keep their independent checksum checks.

## Code quality

Install the Node dependencies with `npm ci`. In a Python virtual environment,
run `python3 -m pip install -r requirements-dev.txt` for the pinned Ruff version.
The fast CI job runs these checks without a compiler catalog or browser.

```sh
npm run lint
npm run format:check
npm run check
npm run test:unit
python3 -m unittest discover -s tools
ruff check tools
ruff format --check tools
```

ESLint checks the application, workers and tests with zero warnings allowed.
All application code in `web/src/` uses strict TypeScript, including Svelte
scripts and both classic workers. The browser and workers have separate type
environments. ESLint applies type-aware rules and rejects JavaScript source
files and untyped Svelte scripts there. Prettier handles HTML, Svelte,
JavaScript, TypeScript, CSS and JSON. Run `npm run format` and `ruff format tools`
to apply formatting. Generated files and vendored CodeMirror are excluded.

## Browser tests

Build at least one package first. Build Nim and Nimony to include comparisons.
Tests use Node 24.20.0 with npm 11.19.0 and start their own loopback server.

```sh
npm ci --include=dev --ignore-scripts --no-audit
npm audit signatures
npm audit --include=dev --audit-level=high
npm run check
npm run test:unit
npm run build
node_modules/.bin/playwright install chromium  # or set CHROMIUM to a local Chromium executable
npm test
```

`npm test` runs the full browser suite. CI runs nine shards on the same site
artifact. The first two exercise the whole compiler catalog on the default
runtime and Linux respectively. The other seven take turns running the remaining
tests in registration order. Reproduce one shard with `NIMPLAY_TEST_SHARD=3/9 npm test`.
The second shard also runs the separate upgrade and rollback command once.

Optional live checks download third-party packages from GitHub and jsDelivr,
run the pinned `nimvcl` and `retroui` examples on Nim 2.4.4, and install `nimx`
with a simulated GitHub rate limit. When the catalog includes Nimony 6.0.0,
they also run the pinned `nimvcl` range lesson. Review `tests/live-packages.cjs`
first. These network-dependent checks run outside CI.

```sh
NIMPLAY_LIVE_PACKAGES=1 node --test --test-name-pattern='Live packages:' tests/browser.cjs
```

### Measuring cold startup

On an idle host run `node tests/startup.cjs path/to/baseline path/to/control dist`.
Each directory must contain a complete build with the same compiler catalog.
The script prints one JSON record per fresh 1280 × 720 Chromium context.
It disables HTTP caching and excludes the warm-up. It measures ten local
uncompressed loads and twelve gzip level 9 loads with 80 ms latency and
625,000 bytes/s download per build. Compare median and range for both the
editor and the enabled Run button. Use `node --test tests/measure.cjs` to
include a separate Linux SDL2 first frame measurement on Nim 2.4.4.

## License

NimPlay is available under the [MIT License](LICENSE). Third-party components,
including CodeMirror, the compilers and the Linux and WASI toolchains, retain
their own licenses. The site build includes `LICENSE` and generates
`THIRD-PARTY-NOTICES.md` for dependencies bundled into the frontend.
