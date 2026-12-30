# Run Nim examples in an article

Add one script to the layout. Readers get Run, Stop, standard input and an
editable copy next to existing Nim fences. The original code stays readable
with JavaScript off or if the library fails to load. For custom controls use
the [Headless SDK](SDK.md). For multiple files or packages use the
[full editor](README.md#embedding-a-runnable-example).

**Local preview.** No public release is recommended yet. The version and
example.org addresses below are test inputs. See [release gates](RELEASES.md)
before using this on a public site.

## Try it locally

Prepare the [toolchain and catalog](README.md#local-build), including Nim
2.4.4. From the repository root run

```sh
npm run build
npm run build:sdk -- --version 1.0.0 --public-base https://static.example.org/nimplay/
python3 -m http.server 8000 --bind 127.0.0.1 --directory build/sdk-site
```

Open [the demo](http://127.0.0.1:8000/sdk/1.0.0/embed.html) and choose Run.
The demo uses a relative script URL. Copy gives the canonical tag for the
configured public base. For a local article, copy the contents of
`build/sdk-site/sdk/1.0.0/embed-snippet.txt` into the layout and replace
only the script URL with `http://127.0.0.1:8000/sdk/1.0.0/nimplay-embed.min.js`.
Serve the article from that same local server. The editor destination is
fixed at build time. For a complete local article see the [Hugo example](examples/blog/README.md).

## Install in a layout

1. Build from trusted inputs or [verify a signed release](SDK.md#verify-a-release)
   with an independently authenticated key. Choose **one** library per page.
2. Copy the full deferred tag from `sdk/<version>/embed-snippet.txt` once.
   Keep the exact version, integrity value, anonymous CORS and referrer
   policy. Keep `data-artifacts` on split sites. On a complete mirror the
   single-host tag resolves `../../artifacts/sha256/` from the script.
3. Render a normal fenced Nim example. No extra markup is required for this HTML.

```html
<pre><code class="language-nim">echo 42</code></pre>
```

The first installed copy owns the document. New and moved blocks are detected
automatically. Cosmetic highlighting preserves edits. Replacing the source
or options resets the block. Removing a block stops its run.

- Use one direct `code` child with `language-nim`, `lang-nim` or
  `data-lang="nim"` on the code, pre or an unambiguous highlighter wrapper.
  Token spans and line breaks are supported. Conflicting markers, ambiguous
  line numbers, controls inside source and unmarked code stay static.
- [Captured layouts](tests/embed-blocks.cjs) cover Chroma, Rouge, Shiki,
  Prism, Docusaurus and highlight.js. Use an explicit component for unmarked
  Pygments output or a bare `nim doc` listing. Check the final HTML after
  changing a renderer or theme.
- Put `data-nimplay-ignore` on a subtree to exclude it. For mixed content,
  sanitize visitor markup and exclude it. Add `data-auto="false"` on the
  trusted tag to enable only explicit examples. A foreign definition of
  `nim-play` keeps ownership of its elements.
- The script's `data-version` selects an exact stable release. The current
  default is 2.4.4. An explicit `version` takes precedence. An unavailable
  version fails visibly.

## Explicit examples and exercises

```html
<nim-play version="2.4.4" editable theme="auto">
  <pre><code>echo "Hello, ", stdin.readLine(), "!"</code></pre>
  <template data-stdin>World&#10;</template>
  <template data-expected>Hello, World!&#10;</template>
</nim-play>
```

Use one direct pre with text or one code element. Escape HTML once. Include
`editable` for Edit. The optional templates accept only text, up to 16,384
UTF-16 units each. Whitespace counts. The example uses an explicit final LF.
Omit both templates for a normal example with empty input.

- Run uses the reader's current input. Check appears with `data-expected`
  and tests the current source against the author's fixed input. Only a
  successful, complete, unescaped result can match. The comparison shows
  input, expected and actual stdout with escaped whitespace and the first
  differing line. Every case is public and the comparison is local.
- Edit opens a native textarea. Copy uses the current source. Reset stops
  the run and restores the original source and input. Only current, valid
  main-file diagnostics can move the cursor in an editable example.
- Open in NimPlay gives the editor the current source and Nim version via
  a URL fragment visible to the destination and browser history. The link
  excludes stdin, output and the article URL. Opening it does not run code.
- The library inserts no CSS. The controls support keyboard navigation and a
  polite status region. Set `theme` to `auto`, `light` or `dark` as a styling
  hook. Your stylesheet can target `nim-play-controls[data-theme="dark"]`
  and parts such as `::part(run)`, `::part(source)`, `::part(stdin)`,
  `::part(status)`, `::part(stdout)` and `::part(stderr)`.

## Prepare selected examples

Only prepare **reviewed local code** in an isolated build with resource limits.
Nim macros and static statements can run during compilation. Never feed this
tool visitor submissions. The build generates WASM without starting that
program. Use the same checkout and inputs for the editor and SDK builds above.

For example, save `echo stdin.readLine()` with one final LF as `hello.nim`.
Include this in the final rendered `index.html`, retaining the LF before
the closing code tag.

```html
<pre data-nim-example="greeting"><code class="language-nim">echo stdin.readLine()
</code></pre>
```

Save `manifest.json` alongside those files. Paths are relative to the manifest.

```json
[{"id":"greeting","source":"hello.nim","nimVersion":"2.4.4","html":"index.html"}]
```

Run `node tools/precompile.mjs manifest.json build/programs` with Chromium and
a new output directory. Use 1–1,000 unique IDs of up to 64 ASCII letters,
digits, underscores or hyphens, starting with a letter or digit. Each ID must
appear exactly once in its declared HTML file. On every page in the manifest,
each runnable `data-nim-example` must match an entry by ID, source and Nim
version. To keep a block live-only, remove its `data-nim-example` attribute.
Source CRLF and CR become LF. All other characters, including the BOM and
trailing newlines, matter.
Warnings, compile-time output, missing programs and different binaries across
two builds and a second UTC clock fail preparation. This cannot prove purity.

Serve the digest-named JSON and WASM files with their licenses under
`/programs/` on the article origin. Use the generated `snippet.txt` in place
of the ordinary tag. It pins the index size and SHA-256 from `metadata.json`.
The generated tag keeps the article's `data-auto` and `data-version` settings.
For a renamed script, the tool identifies Embed by the current release's
SHA-384 hash in `integrity`.
Use at most one Embed tag per page. Pages without one use automatic discovery
and the SDK's default Nim version. Each manifest produces one tag, so prepare
pages with different settings separately. An explicit `<nim-play version="…">`
can still select another Nim version in the same manifest.
For a project prefix change only `data-examples` to an origin-relative
directory such as `/guide/programs/`. Keep previous objects for older pages.
See `examples.html` for the markup and `csp.txt` for the connection policy.

An unchanged prepared example fetches the verified index and its own program
on Run. Changing stdin reuses the program while it is cached. The page keeps
up to 16 MiB of verified programs in memory. Running an evicted example
downloads its program again. Editing source reveals the compiler download
and requires an explicit compile action. Reset returns to the prepared
path. A missing, altered or incompatible program stops the run. There is no
automatic compiler retry. Only the site owner's trusted build can associate a
source with a program. Hashes protect that association in transit.

## Hosting, privacy and limits

Use HTTPS with Web Crypto, WebAssembly, Blob workers, fetch and gzip decoding.
Loopback HTTP is for local development. Follow the [SDK hosting rules](SDK.md#hosting-and-trust).
For a minimal article policy, replace the hash and artifact origin below
with your verified values. The demo also pins its own copy-button script.

```text
default-src 'none'; script-src 'sha384-REPLACE_WITH_EMBED_HASH' 'wasm-unsafe-eval'; worker-src blob:; connect-src 'self' https://cdn.example.org; style-src 'none'; frame-src 'none'
```

The library runs with page privileges. Other page scripts can read code and
input. Static hosts see request metadata. Opening or editing an article
downloads no compiler or program. Runs use fresh workers, with shared
verified components and independent cancellation. Edits stay in memory.
A cold live run of Nim 2.4.4 needs about 37 MB before HTTP compression.
Prepared programs are limited to 16 MiB and their index to 1 MiB. Both paths
limit source to 1 MiB UTF-8, combined output to 256 KiB, worker time to
30 seconds and total time to 180 seconds. These deadlines cannot enforce
hard memory or CPU quotas.

To update or roll back, verify the release and replace the entire tag and
CSP hash together. Recheck prepared examples against the selected toolchain.
Keep a static link to the editor where scripts or required APIs are blocked.
Run `npm run test:embed` and `npm run test:prepared` against the generated
files. The [release rehearsal](RELEASES.md) covers separate hosting and recovery.
