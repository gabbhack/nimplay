# Split hosting and recovery

**Local rehearsal only.** The current Pages workflow still serves the editor from
`dist/`. It does not publish an SDK, release sources or objects. The unsigned
candidate job has no deployment credentials. The example domains, versions
and budgets below illustrate the format. No public signing key, live CDN,
approved inventory or production release is supplied here.

## Test a split build

Start with the [local toolchain and catalog](README.md) including the formatter,
WABT, Linux layers, notices and corresponding source. Run from the repository root
with the Node, Python, Chromium and GnuPG versions in the [agent guide](AGENTS.md).
Use a fresh checkout for this rehearsal so `build/previous` is available.

```sh
npm run build
mkdir -p build
mv dist build/previous
NIMPLAY_ARTIFACT_BASE=http://127.0.0.1:8951/artifacts/sha256/ \
NIMPLAY_SOURCE_BASE=https://example.org/releases/download/linux-1.0.0/ \
npm run build
python3 tools/test_static_site.py
python3 tools/test_assemble_releases.py
npm run test:split
NIMPLAY_PREVIOUS_SITE=build/previous NIMPLAY_SITE=build/pages-site npm run test:upgrade
```

Omit both variables for the usual single-host editor. Setting both embeds the
artifact directory into the editor and formatter at build time. Run `npm run build`
again when changing the artifact URL or switching hosting modes. Both split
builds and archive recovery verify the URL in the editor and formatter bundles.
The editor's own decoder checks the complete catalog. Each Nim version,
including development builds, must list all shared WASI files under `wasi`.
A split release also requires the same Linux components, hashes, sizes and
layer assignments for every Nim version.

Plain HTTP is permitted only on loopback for local editor tests. Use canonical
HTTPS directory URLs for a release. The source URL must identify a fixed,
versioned set of downloadable files. Reuse an existing URL only for
byte-identical sources.

The split build preserves all inputs under `dist/` and prepares these outputs.

| Output | Contents |
| --- | --- |
| `build/pages-site/` | Editor, workers, CodeMirror, offline shell, catalog, formatter manifest, fflate, notices and links to corresponding source |
| `build/objects/` | One file per `artifacts/sha256/<digest>/<name>`, including WABT and the SDK compiler subset |
| `build/linux-sources/` | Source archives, kernel parts and their own `SHA256SUMS`. Follow the generated Linux notices page to verify and reassemble them |
| `build/inventory.json` | Exact object paths, hashes, sizes, commit, asset and source destinations, and Pages byte count |
| `build/SHA256SUMS` | Checksums for these four outputs, ready for independent review |

The generated checksums cover the final files. Preserve `.nojekyll` when copying
or archiving. Generate and verify the [dual SDK and Embed candidate](SDK.md) with
the same artifact prefix. Smoke-test the actual script and editor bytes on a
staging host before signing. An SDK can also pin an earlier editor's components.

### Rehearse a retained upgrade

Restore the two verified Pages trees to `build/previous/` and
`build/pages-site/`. Restore the corresponding `objects/` trees to
`build/previous-objects/` and `build/objects/`, or place their verified union
in `build/objects/`. Keep the old compiler files in place for a single-host
release. Repeat the upgrade command above with two builds that have different
Nim 2.4.4 component digests to exercise selective downloads in both directions.

The test switches only the frontend. It reads each artifact prefix from
`sw.js` and serves both sets of files on a separate loopback origin. Playwright
relays HTTPS requests for those exact prefixes locally, retaining the release
URLs seen by the browser. The generated editor and worker bytes stay intact.
This checks offline upgrades and rollback. Measure HTTP cache hits, CORS and
TLS separately on staging and the final host.

## Archive inputs

Only an approved release operator can select the independently authenticated
keyring, release prefixes, protected commit and immutable archive inputs.
Never sign a PR artifact or use a key shipped inside a release. Test fixtures use
temporary keys and are unsuitable for public distribution.

After the release gates pass, retain a detached signature named `SHA256SUMS.sig`
beside each signed manifest. Keep the two uncompressed tar archives separate.
This example expects already signed releases and a fresh destination.

```sh
tar -cf build/editor.tar -C build pages-site objects linux-sources inventory.json SHA256SUMS SHA256SUMS.sig
tar -cf build/sdk.tar -C build/sdk-site sdk artifacts
sha256sum build/editor.tar build/sdk.tar build/SHA256SUMS "build/sdk-site/sdk/$VERSION/SHA256SUMS"
```

Pin the archive digests and GitHub release asset IDs in a reviewed inventory.
Keep one record per retained SDK version and supported editor build. An editor
selection uses its archive digest because a new scheduled build can resolve
different devel revisions at the same commit. The following JSON uses placeholders.

```json
{
  "schema": 1,
  "publicBase": "https://static.example.org/play/",
  "artifactBase": "https://cdn.example.org/artifacts/sha256/",
  "editor": "<editor archive SHA-256>",
  "maxPagesBytes": 900000000,
  "maxObjectBytes": 9000000000,
  "releases": [
    {
      "kind": "editor",
      "schema": 1,
      "commit": "<40 lowercase hex digits>",
      "assetId": 1,
      "archiveSha256": "<editor archive SHA-256>",
      "sumsSha256": "<editor SHA256SUMS digest>",
      "sourceBase": "https://example.org/releases/download/linux-1.0.0/"
    },
    {
      "kind": "sdk",
      "schema": 2,
      "version": "1.0.0",
      "commit": "<40 lowercase hex digits>",
      "assetId": 2,
      "archiveSha256": "<SDK archive SHA-256>",
      "sumsSha256": "<SDK SHA256SUMS digest>",
      "playgroundBase": "https://static.example.org/play/"
    }
  ]
}
```

## Restore or roll back

Retrieve each pinned asset by ID into a trusted local archive cache. Name each
file `<archiveSha256>.tar`. Keep the keyring outside this cache. Provide the digest
of the reviewed inventory from a separate trusted channel. Run the assembler
with a new output directory.

```sh
python3 tools/assemble_releases.py retained.json build/archives build/recovered \
  --keyring "$KEYRING" --inventory-sha256 "$APPROVED_INVENTORY_SHA256" \
  --object-store build/local-store
```

Every cache hit gets verified. The assembler rejects unsafe or duplicate paths,
links, inconsistent checksums, missing files, unapproved destinations, stale
inventory bytes and budget overruns. It checks every local path and digest in
the offline manifest against the archived site and rejects conflicting sizes
for a shared object before deduplication. Editors can share a `sourceBase` only when
their Linux source checksums are identical. It assembles the selected editor with the
exact signed scripts in `pages-site/`, the union of retained `objects/`, each
editor's corresponding `sources/<archiveSha256>/` and a copy of `retained.json`.
The optional local store simulates conditional creation. Existing bytes must
match, no files are removed, and an interrupted copy can be resumed with a new
assembly. This command makes no network requests.

To rehearse rollback, approve a new inventory changing only `editor` to an earlier
retained archive. Preserve every SDK, editor object and corresponding source
record. Restore from scratch and verify the old editor with all retained scripts.
An SDK-only or single-host archive still requires same-origin compiler paths.
Verify those archives with `tools/release_sdk.py` and keep their original mirrors
intact. Split assembly refuses to move them to a host missing those paths.

## Public release gates

The local assembler does not fetch GitHub assets, enforce branch protection,
update DNS, upload to R2 or alter Pages. Before the first public release, arrange
independent signing-key distribution and a reviewed, append-only inventory.
Provisioning and publication require separate authorization.

- Publish and verify the versioned corresponding sources first. Preserve kernel
  parts, notices and checksums for every distributed revision.
- Require the editor shards, SDK, Embed, advisories, split and upgrade checks,
  plus the exact unsigned browser and CDN evidence before signing. Test HTTPS
  CORS, MIME, decoded lengths, hashes, missing files, redirects and internal gzip
  bytes from unrelated article origins. Compare cold and warm runs with CDN hit
  headers and actual R2 read counts. Repeat on the final host.
- Route every Pages writer through one serialized, non-cancelling promotion.
  Recheck the latest approved inventory and intended editor immediately before
  writing. Create missing objects conditionally, verify existing bytes and stop
  on conflicts. Verify every public object before deploying the exact tested
  Pages tree. Preserve prior URLs through the editor transition and check old
  tabs, offline upgrades and rollback before removing any legacy paths.
- Verify the live deployment and signed digests before recommending a tag.
  Recover the previous editor with the latest retained union on failure.
  Keep all signing, bucket and publication credentials outside PR jobs.
