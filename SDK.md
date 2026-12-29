# NimPlay Headless SDK

Run a single Nim program in the reader's browser using your own controls. The
SDK uses the standard library and WASI. It accepts a single `main.nim` and
optional text input. It has no editor, iframe, package installation, flags,
Linux runtime or server execution. It does not register a service worker.

For generated controls on existing fences use [NimPlay Embed](EMBED.md).
Both scripts ship in one candidate with separate hashes. The public release
is pending. The example addresses below are for local testing only.

## Add it to an article

1. [Build your own](#build-and-test) or obtain a signed release once available. The SDK is distributed separately from the playground.
2. [Verify the release](#verify-a-release) when installing or updating it.
   Copy **the whole tag** from `sdk/<version>/snippet.txt` or the verified example's
   **Copy** button. Keep it in the site's HTML. The release already includes
   the SHA-384 hash, `crossorigin="anonymous"` and `referrerpolicy="no-referrer"`.
3. Put your controls and your local script after the tag. A classic script
   loads in order. With the SDK tag alone, no compiler files are requested.

```html
<button id="run" disabled>Run</button>
<button id="stop" disabled>Stop</button>
<pre id="output" aria-live="polite">Loading NimPlay…</pre>
<script src="./article.js"></script>
```

In `article.js` choose a version listed by the release. All examples should
wait for a reader action. Never run code from a URL automatically.

```js
const output = document.querySelector('#output')
const run = document.querySelector('#run')
const stop = document.querySelector('#stop')
if (!window.NimPlay) {
  output.textContent = 'NimPlay could not load.'
} else {
  const nim = window.NimPlay.createNim({ version: '2.4.4' })
  run.disabled = false
  output.textContent = ''
  stop.onclick = () => nim.stop()
  run.onclick = async () => {
    run.disabled = true
    stop.disabled = false
    try {
      const result = await nim.run('echo "Hello, ", stdin.readLine()', {
        stdin: 'World\n',
        onProgress: ({ stage }) => { output.textContent = stage }
      })
      output.textContent = [
        ...result.diagnostics.map(d => d.message), result.stdout, result.stderr
      ].filter(Boolean).join('\n')
    } catch (error) {
      output.textContent = error.name === 'AbortError' ? 'Stopped' : error.message
    } finally {
      run.disabled = false
      stop.disabled = true
    }
  }
}
```

### API

- `createNim({version})` accepts an exact stable Nim version, independent of
  the SDK version. Bad arguments throw `NimPlayError` synchronously here.
- `nim.run(source, { stdin, signal, onProgress })` returns a promise. All options
  are optional. Source is limited to 1 MiB UTF-8, input to 16,384 UTF-16 code
  units. Supply any desired line endings. Combined output is capped at 256 KiB.
  Progress stages may repeat or be skipped. Download counters measure bytes
  after HTTP decoding. The initial download for Nim 2.4.4 is about 37 MB before
  HTTP compression. Verified components are reused within the site.
- Compilation errors, nonzero exits, output limits and traps resolve with a result.
  Check `compiled && exitCode === 0 && !truncated && trap === undefined`.
  The result includes `version`, `stdout`, `stderr`, `escaped`, `diagnostics` and
  optional `compileMs` and `runMs`. Compiler output can appear in stderr.
  Known locations are one-based with UTF-8 byte columns. Unknown locations
  can have zero coordinates. Render all output as text.
- Use one client with a separate AbortSignal per example. Aborting a signal
  cancels its calls. `stop()` cancels all calls on this client. Both reject
  with `AbortError`. Call `dispose()` on teardown to stop and retire the client.
  Time limits are 30 seconds in the worker and 180 seconds including the queue
  and downloads. They cannot guarantee hard CPU or memory limits.
- Other rejections are `NimPlay.NimPlayError` with a stable `code`.
  Handle `INVALID_ARGUMENT`, `DISPOSED`, `VERSION_UNAVAILABLE`, `UNAVAILABLE`,
  `DOWNLOAD`, `INTEGRITY`, `TIMEOUT`, `PROTOCOL` and `WORKER`. A blocked script
  never provides the global API. Do not retry with an unpinned script.

Include the single `nimplay.min.d.ts` file in the page project's TypeScript
configuration. Script and module consumers can both check `window.NimPlay`
and use `NimPlay.RunResult`. The library is a classic script with no ESM exports.

## Hosting and trust

[Subresource Integrity](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Subresource_Integrity)
pins the exact script in your HTML. That script embeds the worker code and a
manifest of eight files per compiler. It verifies size and SHA-256 on downloads
and persistent cache reads before creating a fresh worker. A compromised file
host can deny service. It cannot change the pinned program by replacing a file.
The CDN sees request metadata such as IP, origin and selected assets. Source,
stdin and output stay in the tab. Page scripts can see them.

The script and Blob worker have the page's origin privileges. Only embed an SDK
build you trust. Pinning does not fix a bug in that build or protect a first
installation if the same compromised site supplies both the code and the hash.
Sites requiring a separate origin for SDK execution cannot use this integration.

Serve over HTTPS. Use a JavaScript MIME type and CORS for the script and
components, for example `Access-Control-Allow-Origin: *` for public static content.
Serve internal `.gz` files without a gzip Content-Encoding. Disable rewriting
and redirects. As an alternative, mirror the whole verified tree and change only
the base URL in your article. For a local copy of just the JS add
`data-artifacts="https://static.example.org/nimplay/artifacts/sha256/"` to the
tag, with the actual directory URL and trailing slash. Keep the same integrity value.

Add the generated hash and [`'wasm-unsafe-eval'`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
to the site's script policy, allow `blob:` in [`worker-src`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/worker-src)
and the component origin in `connect-src`. The generated example shows the
directives for this release. No JS eval, inline script, iframe or blanket script
permission for the CDN is necessary. A WASM prohibition stops Run before any
compiler requests. A Blob worker prohibition may be reported only after download.

## Build and test

Follow the [project prerequisites](README.md#local-build), including the npm policy,
a generated compiler catalog, Playwright Chromium and GnuPG. From the repository root:

```sh
npm run build
npm run build:sdk -- --version 1.0.0 --public-base https://static.example.org/nimplay/
npm run test:sdk
python3 -m http.server 8000 --bind 127.0.0.1 --directory build/sdk-site
```

Open [the local example](http://127.0.0.1:8000/sdk/1.0.0/index.html).
The URL above is illustrative. The example runs from its own relative files,
while the copied snippet targets the configured public base. The tests use two
loopback servers, disposable test keys and the exact built script. Supply the
previous verified SDK tree in `build/previous-sdk/` to test an upgrade. Without
one the test uses two different local scripts. The editor tests remain separate.

For a full candidate add `--release` to require all stable pins. The build
writes `release.json` with the shared catalog, sizes, SRI values, Embed
default and resolved destinations. The default editor is at the public base.
For independent hosts, use canonical HTTPS directories with a trailing slash.

```sh
npm run build:sdk -- --release --version 1.0.0 \
  --public-base https://static.example.org/nimplay/ \
  --artifact-base https://cdn.example.org/artifacts/sha256/ \
  --playground-base https://editor.example.org/play/
npm run test:sdk
npm run test:embed
npm run test:prepared
```

Split tags carry the artifact directory. In a complete local mirror of a
split build use `portable.html` or `portable-embed.html`. The portable snippets
assume an article at the mirror root. The editor destination stays pinned.

## Verify a release

Use a current, independently authenticated signing fingerprint. Confirm the
key is valid and has not been revoked. Export only that public key into a
dedicated binary keyring outside the downloaded directory. [gpgv](https://www.gnupg.org/documentation/manuals/gnupg/gpgv.html)
trusts every key in the supplied keyring. Never use a keyring from the candidate.

```sh
gpg --fingerprint "$FINGERPRINT"
gpg --export "$FINGERPRINT" > "$HOME/nimplay-release.gpg"
python3 tools/release_sdk.py build/sdk-site --keyring "$HOME/nimplay-release.gpg" \
  --version "$VERSION" --public-base "$PUBLIC_BASE"
```

For a split release add the same `--artifact-base` and, when applicable,
`--playground-base` to the verification command. Verify against the approved
values from outside the archive. Historical SDK-only archives use the original
two arguments for version and public base. The verifier checks the complete
signed inventory before installation.

Use a trusted checkout of the verification tools. To check just the tag from
the root of an unpacked release with GNU tools, verify the signature first:

```sh
dir="sdk/$VERSION"
gpgv --keyring "$HOME/nimplay-release.gpg" "$dir/SHA256SUMS.sig" "$dir/SHA256SUMS" &&
  sha256sum --check --strict "$dir/SHA256SUMS" &&
  cat "$dir/snippet.txt"
```

## Publish or roll back

1. On protected `master`, dispatch **Build** with both `sdk_version` and
   `sdk_public_base`. Supply `sdk_artifact_base` and `sdk_playground_base` when
   using separate destinations. This dispatch skips Pages deployment. The release
   build requires all stable pins. Only after the browser, SDK and advisory
   checks pass, download `nimplay-sdk-<version>-unsigned` into a fresh
   `build/sdk-site/`. Ordinary builds use a test URL and no release key.
2. On the trusted release machine review the workflow, commit, version, base,
   licenses, sources, script and checksums against the approved inputs. Check
   the previous release and run the cross-origin example in Firefox as well.
   Sign the exact tested tree with a separately held key. Never sign a PR artifact.

   ```sh
   (cd build/sdk-site && sha256sum --check --strict "sdk/$VERSION/SHA256SUMS") &&
     gpg --local-user "$FINGERPRINT" --detach-sign "build/sdk-site/sdk/$VERSION/SHA256SUMS"
   ```

3. Verify as above. For split hosting follow the [retention and deployment
   gates](RELEASES.md). For a complete self-hosted mirror only, add
   `--publish-to "$STATIC_ROOT"` to the Python command to
   install outside the editor deployment. Use an existing subdirectory of the
   target filesystem, such as `/mnt/releases/public` when `/mnt/releases` is the
   mount point. The installer stages files in the writable parent directory.
   Keep the staging area outside the web root and use a filesystem with hard-link
   support. The installer rejects symlinks and filesystem boundaries in destination
   paths. New components go first, then the version directory. Repeating
   identical bytes is safe. A conflict stops the install. Retain all old paths.
4. Fetch the published files, verify the served bytes and headers, then test
   the pinned tag from another origin. Attach the signed tree to a repository
   release and recommend the version only after these checks. Publish the
   fingerprint independently of the download server.

The owner updates by replacing the complete tag and corresponding CSP hash.
To roll back, restore the previous trusted pair. Never redirect an old URL to
new code. For a faulty release stop recommending it and notify site owners to
remove the tag or switch to a trusted version. Previously pinned copies cannot
be remotely patched or reliably revoked.
