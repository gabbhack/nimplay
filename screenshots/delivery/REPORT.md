# NimPlay delivery · [#41](https://github.com/gabbhack/nimplay/pull/41) through [#52](https://github.com/gabbhack/nimplay/pull/52)

**The stack is open. Hold the merge and deployment.** P01 through P06 stay in draft because the inherited Astro dependency tree fails the high-severity audit. P07 removes that tree. P07 through P12 passed their own checks and are available for review. The npm policy bootstrap also needs maintainer review. No repository settings were changed.

Compared with the migration, P12 reduced startup JS from **254,550 to 154,098 gzip bytes**. In the first matched trial, median time until Run became available fell from **1,006.9 to 597.4 ms** on the limited profile. Both [Effect decisions](#native-compiler-and-package-decision) passed. See the [final measurements](#final-measurements), [registry checks](#npm-ci-and-exceptions), [review record](#independent-review-and-regressions) and [release artifact](#release-artifact).

## Ordered pull requests

Checked 2026-12-24 19:48 UTC. The 16 earlier PRs [#25](https://github.com/gabbhack/nimplay/pull/25) through [#40](https://github.com/gabbhack/nimplay/pull/40) still form a separate migration stack. Refreshed master `5d72db4e2e460c6101cfa2ae79c70f605630ed50` has the same tree as `5ce03a6`. The migration head is 67 commits ahead. P01 starts directly at [`de5b8ef`](https://github.com/gabbhack/nimplay/commit/de5b8efcf9f45c2be856d62313f842098ace40cf). Each later base is the preceding head.

Local counts are unit / focused browser tests. GitHub counts are browser / release upgrade tests, taken from each successful test job. Suites overlap between PRs. Counts should be read per row. CI links point to the workflow runs on the listed heads.

| Change | Base | Head | Lines | Local | GitHub | CI |
|---|---|---|---:|---:|---:|---|
| P01 [#41 · npm policy and CI](https://github.com/gabbhack/nimplay/pull/41) | [#40](https://github.com/gabbhack/nimplay/pull/40) | [`e37adb8`](https://github.com/gabbhack/nimplay/commit/e37adb895824828867023e761f6bc5944f83f6c3) | +329/−26 | 21 / 7 | 284 / 1 | [advisories failed](https://github.com/gabbhack/nimplay/actions/runs/51643540290) |
| P02 [#42 · Drafts and embed navigation](https://github.com/gabbhack/nimplay/pull/42) | [#41](https://github.com/gabbhack/nimplay/pull/41) | [`aefe61a`](https://github.com/gabbhack/nimplay/commit/aefe61a9a919a6983f3c2082e6de6359845d72aa) | +185/−64 | 21 / 12 | 287 / 1 | [advisories failed](https://github.com/gabbhack/nimplay/actions/runs/51644483541) |
| P03 [#43 · Compiler intent and links](https://github.com/gabbhack/nimplay/pull/43) | [#42](https://github.com/gabbhack/nimplay/pull/42) | [`1d95eb6`](https://github.com/gabbhack/nimplay/commit/1d95eb6d5d665380aff079a7c8187159c79d38f1) | +95/−21 | 22 / 7 | 288 / 1 | [advisories failed](https://github.com/gabbhack/nimplay/actions/runs/51644497324) |
| P04 [#44 · Legacy package cache](https://github.com/gabbhack/nimplay/pull/44) | [#43](https://github.com/gabbhack/nimplay/pull/43) | [`181dd4e`](https://github.com/gabbhack/nimplay/commit/181dd4ecf2deb75cd3701b0d1064ea4e236fcfed) | +268/−50 | 22 / 13 | 293 / 3 | [advisories failed](https://github.com/gabbhack/nimplay/actions/runs/51645131980) |
| P05 [#45 · Offline repair](https://github.com/gabbhack/nimplay/pull/45) | [#44](https://github.com/gabbhack/nimplay/pull/44) | [`507c399`](https://github.com/gabbhack/nimplay/commit/507c39984ba40b3c8a73ec3917e715b5462ce389) | +76/−8 | 22 / 5 | 293 / 3 | [advisories failed](https://github.com/gabbhack/nimplay/actions/runs/51645144738) |
| P06 [#46 · Copied asset sizes](https://github.com/gabbhack/nimplay/pull/46) | [#45](https://github.com/gabbhack/nimplay/pull/45) | [`0b6240c`](https://github.com/gabbhack/nimplay/commit/0b6240c83963510cc480e9fe7141c67540da0d9f) | +85/−35 | 22 / 26 | 294 / 3 | [advisories failed](https://github.com/gabbhack/nimplay/actions/runs/51645165801) |
| P07 [#47 · Vite build](https://github.com/gabbhack/nimplay/pull/47) | [#46](https://github.com/gabbhack/nimplay/pull/46) | [`6bcd859`](https://github.com/gabbhack/nimplay/commit/6bcd85916b1b970a6724619af3ccebba2e374f4c) | +696/−5,908 | 22 / 33 | 294 / 3 | [passed](https://github.com/gabbhack/nimplay/actions/runs/51646056890) |
| P08 [#48 · Workspace preload](https://github.com/gabbhack/nimplay/pull/48) | [#47](https://github.com/gabbhack/nimplay/pull/47) | [`1d021ee`](https://github.com/gabbhack/nimplay/commit/1d021eec47ede59b3a94b95428a1ceffdcce4bcc) | +166/−3 | 22 / 24 | 295 / 3 | [passed](https://github.com/gabbhack/nimplay/actions/runs/51646416467) |
| P09 [#49 · Compiler job lifetimes](https://github.com/gabbhack/nimplay/pull/49) | [#48](https://github.com/gabbhack/nimplay/pull/48) | [`b93e043`](https://github.com/gabbhack/nimplay/commit/b93e0431b19cfc2417235d5f80330e4922d839d9) | +330/−217 | 23 / 14 | 297 / 3 | [passed](https://github.com/gabbhack/nimplay/actions/runs/51648210475) |
| P10 [#50 · Package operations](https://github.com/gabbhack/nimplay/pull/50) | [#49](https://github.com/gabbhack/nimplay/pull/49) | [`132ed9d`](https://github.com/gabbhack/nimplay/commit/132ed9d03e3dd670dd3c50646ee4b7ce08cf2768) | +271/−195 | 26 / 13 | 299 / 3 | [passed](https://github.com/gabbhack/nimplay/actions/runs/51648221798) |
| P11 [#51 · Native decoders](https://github.com/gabbhack/nimplay/pull/51) | [#50](https://github.com/gabbhack/nimplay/pull/50) | [`0967d0a`](https://github.com/gabbhack/nimplay/commit/0967d0acf32c25866063a7ecd9eaf5ff45c97d7d) | +523/−296 | 29 / 40 | 300 / 3 | [passed](https://github.com/gabbhack/nimplay/actions/runs/51648232407) |
| P12 [#52 · Workspace cleanup](https://github.com/gabbhack/nimplay/pull/52) | [#51](https://github.com/gabbhack/nimplay/pull/51) | [`9014a42`](https://github.com/gabbhack/nimplay/commit/9014a42a9ad4d7796e5f7ab0014dcfc4840ae843) | +167/−275 | 31 / 120 | 298 / 3 | [passed](https://github.com/gabbhack/nimplay/actions/runs/51648891987) |

<details><summary>All base and head commit IDs</summary>

| PR | Head branch | Base SHA | Head SHA |
|---|---|---|---|
| [#41](https://github.com/gabbhack/nimplay/pull/41) | `feature/npm-supply-chain` | `de5b8efcf9f45c2be856d62313f842098ace40cf` | `e37adb895824828867023e761f6bc5944f83f6c3` |
| [#42](https://github.com/gabbhack/nimplay/pull/42) | `bugfix/protect-workspace-startup` | `e37adb895824828867023e761f6bc5944f83f6c3` | `aefe61a9a919a6983f3c2082e6de6359845d72aa` |
| [#43](https://github.com/gabbhack/nimplay/pull/43) | `bugfix/preserve-generation-intent` | `aefe61a9a919a6983f3c2082e6de6359845d72aa` | `1d95eb6d5d665380aff079a7c8187159c79d38f1` |
| [#44](https://github.com/gabbhack/nimplay/pull/44) | `bugfix/read-legacy-package-cache` | `1d95eb6d5d665380aff079a7c8187159c79d38f1` | `181dd4ecf2deb75cd3701b0d1064ea4e236fcfed` |
| [#45](https://github.com/gabbhack/nimplay/pull/45) | `bugfix/offline-toolchain-recovery` | `181dd4ecf2deb75cd3701b0d1064ea4e236fcfed` | `507c39984ba40b3c8a73ec3917e715b5462ce389` |
| [#46](https://github.com/gabbhack/nimplay/pull/46) | `feature/compact-static-assets` | `507c39984ba40b3c8a73ec3917e715b5462ce389` | `0b6240c83963510cc480e9fe7141c67540da0d9f` |
| [#47](https://github.com/gabbhack/nimplay/pull/47) | `feature/vite-svelte-build` | `0b6240c83963510cc480e9fe7141c67540da0d9f` | `6bcd85916b1b970a6724619af3ccebba2e374f4c` |
| [#48](https://github.com/gabbhack/nimplay/pull/48) | `feature/preload-workspace` | `6bcd85916b1b970a6724619af3ccebba2e374f4c` | `1d021eec47ede59b3a94b95428a1ceffdcce4bcc` |
| [#49](https://github.com/gabbhack/nimplay/pull/49) | `feature/native-compiler-jobs` | `1d021eec47ede59b3a94b95428a1ceffdcce4bcc` | `b93e0431b19cfc2417235d5f80330e4922d839d9` |
| [#50](https://github.com/gabbhack/nimplay/pull/50) | `feature/native-package-installs` | `b93e0431b19cfc2417235d5f80330e4922d839d9` | `132ed9d03e3dd670dd3c50646ee4b7ce08cf2768` |
| [#51](https://github.com/gabbhack/nimplay/pull/51) | `feature/native-payload-validation` | `132ed9d03e3dd670dd3c50646ee4b7ce08cf2768` | `0967d0acf32c25866063a7ecd9eaf5ff45c97d7d` |
| [#52](https://github.com/gabbhack/nimplay/pull/52) | `feature/simplify-workspace` | `0967d0acf32c25866063a7ecd9eaf5ff45c97d7d` | `9014a42a9ad4d7796e5f7ab0014dcfc4840ae843` |

</details>

Each head passed lint, formatting, three TypeScript checks, Svelte diagnostics, Ruff, local tests, a separate build, `git diff --check` and eight compiler jobs. The PR workflow skips deployment by design. The [P01 browser job](https://github.com/gabbhack/nimplay/actions/runs/51643540290/job/159636914295) and [P06 browser job](https://github.com/gabbhack/nimplay/actions/runs/51645165801/job/159644007905) first failed on the inherited interrupted download fixture. The P06 log also recorded the double Playwright route handling. Only the test jobs were rerun, on the same heads. P12 stabilizes the fixture.

## Independent review and regressions

Each row received two independent reviews by agents who did not author its change. One checked behavior and error paths. The other checked simplicity, coverage, dependencies and operating costs. Reviewers rechecked fixes and affected descendants on their final commits. These are engineering reviews, separate from maintainer approval. Links in the table show local fixture screenshots.

| PR | Reproduction, resolution and repeat review |
|---|---|
| P01 | The initial bootstrap depended on the migration commit ID. A tree-equivalent retarget failed. The revised workflow checks the tree and the lock delta. Policy tests reject noncanonical dates and an alternate shrinkwrap. Both reviewers checked `e37adb8`. The external advisory finding remains open. |
| P02 | Five cases failed on P01. Delaying IndexedDB let a reload discard `echo 33` and restore `echo 22`. The embed link could open another draft. A catalog 404 disabled local commands. Review also found a superseded compressed link could enable Ctrl+K early on `347f9e7`. The current history entry now gates [input and navigation](p02-blocked.png). [Local commands](p02-commands.png) recover before the catalog. |
| P03 | Three cases failed against the revised P02. Switching compilers silently changed LLVM to Run. [Ctrl+Enter executed the program](before-switch.png). Updated the obsolete fallback assertion. The pane now [retains unavailable LLVM](after-switch.png). The [old duplicate field fallback](before-duplicate.png) now [rejects the link without replacing the project](after-duplicate.png). Orphaned pane options also fail. Reviewed on the new base. |
| P04 | The old UI installed `kit` and a synthetic 129-character name. P03 lost sight of the valid root. Reuse complete [legacy closures](legacy-cache.png), account for the full cache and [protect invalid storage](invalid-cache.png). The first fix still transferred bodies for package 129. The second test failed on `feb2158` and passed at `181dd4e`. Registry prevalence is unknown. |
| P05 | On P04 the offline transition said “Failed to fetch”. [Recovery](p05-reconnect.png) names missing files and the transfer size. The [repaired site](p05-repaired.png) runs offline. A separate same-length corruption test forced a digest recheck. |
| P06 | The copied assets failed the new release assertion on P05. Minifying from stdin retained classic-script behavior. Rechecked four output changes, 330 identical files, licenses, CSS, ZIP, editor history and final shell hashes. |
| P07 | The [entry](p07-svelte.png), [embed](p07-embed.png) and [missing bundle](p07-missing-entry.png) work with Vite. The first removal broke formatting when three generated Astro paths remained from an older checkout. Restored ignore rules, retained those files and repeated the checks at `6bcd859`. |
| P08 | No preload existed on P07. Verified a single request on root and nested paths, [interruption](p08-interrupted.png), missing chunks, mixed releases and rollback. Rechecked after the P07 correction. |
| P09 | P08 leaked a formatter, a deadline and a manager lock on teardown. The first native version lost Retry for a returned failure. The HTTP 503 regression failed at `fb9b173` and passed at `b93e043`. |
| P10 | The package registry deadline appeared as a generic failure on P09. On `031cc61` a delayed body still looked like a user abort. Tested both [deadline stages](p10-timeout.png) and a real streaming response. Rechecked at `132ed9d`. |
| P11 | Narrowed persisted package types and exercised every optional worker result field. A [bad Git tree](p11-invalid-git.png) and [bad CDN listing](p11-invalid-cdn.png) failed before source fetches. Retried successfully with good metadata. Rechecked after the P10 fix. |
| P12 | Verified queue snapshots, issue links, downloads, pin revisions, packed data, unavailable compilers and embedded paths. An inherited interrupted-download fixture failed on CI and once in 30 runs on `002eced`. Two failures in 60 trials without NimPlay isolated a Playwright routing race. The one-shot reset now uses the same context router as its retry. All 100 repetitions passed. Both reviewers rechecked `9014a42`. |

A fresh independent reviewer inspected the complete range from `de5b8ef` through `9014a42`, including all lock transitions, policy and unit tests, the delivery manifest, license checks, the 1,695-case decoder comparison and the final routing fix. No unresolved code findings remained within that review scope.

### Diff and operational details

- The stack changes 66 files, +3,177/−7,084 lines. The lockfile contributes +643/−5,901, `web/src` contributes +991/−836 and tests contribute +1,146/−249. P12 itself removes a net 67 application lines and 41 test lines. It builds portable state directly, filters mounted files once and reuses the captured regression input. Test-facing workspace exports beyond `start` fell from 13 to 10. P11's validators still need the `PackageFile` and `RegistryRecord` types.
- CodeMirror JS and Nim mode fell from 383,338 to 175,278 bytes, editor CSS from 8,542 to 5,779 and lazy fflate from 90,922 to 32,585. WABT remains 690,700 bytes. The one-time dispatcher change invalidates eight compiler keys. A later site-only edit changed zero. Changes to webnim, webparse and webpretty changed only their five, two and one matching keys.
- After an explicit offline repair request, Nim 2.4.4 needed just `nim.js`, `nim.wasm`, `wasi.js` and `sysroot.gz`. The P05 fixture measured 7,921,203 component bytes forward and 7,917,366 back, against 36,789,716 and 36,785,879 for the full sets. Both directions printed 42 and exited with code 0 after disconnecting again. The test compares catalogs and checksums, so changing payload sizes does not invalidate it.

## npm, CI and exceptions

**P01–P06 remain blocked.** The npm audit on that lock reported two high results (`domutils`, `css-select`) and four moderate results (`css-what`, `svgo`, `astro`, `@astrojs/svelte`). All six come through the SVG build path. P01 explicitly preserves the audited dependency versions. P07 drops the path by replacing Astro and promoting the existing Vite 8.4.6 and Svelte plugin 7.4.0 pins. Repeated published audits after removal returned zero findings. Keep the high-severity gate enforced on earlier heads.

| Lock range | Exact direct pins | Lock entries | Installed and signed | Verified provenance | CycloneDX components | High / moderate |
|---|---:|---:|---:|---:|---:|---:|
| P01–P06 | 26 | 549 | 433/433 | 179 | 530 | 2 / 4 |
| P07–P10 | 23 | 198 | 170/170 | 74 | 198 | 0 / 0 |
| P11–P12 | 22 | 194 | 166/166 | 70 | 194 | 0 / 0 |

[Registry coverage by package and version](npm-coverage.md) identifies every optional entry absent from the Linux install and each installed entry without verified provenance. All three locks had zero invalid or missing signatures on installed packages. The lock-only inventory stays outside `dist`. No direct or transitive Effect package remains.

- **Trusted bootstrap.** Review the first workflow and policy before adoption. P01 accepts the audited migration tree with a private root version for the SBOM and unchanged dependencies. Later PRs read policy code from their base. Each install path checks Node 24.20.0 and npm 11.19.0, disables dependency scripts, uses strict peers and leaves both manifests clean. The read-only check job verifies signatures before project scripts. External actions are pinned. The deploy job alone has write access.
- **Age policy.** Three policy tests cover 168 hours on both sides of the boundary, scopes, aliases, nested and platform records, metadata gaps, changed integrity and unchanged versions. The local fixture selected 15-day-old 1.0.0 for a range, rejected a one-day-old 1.1.0 pin and installed 1.1.0 from a previously frozen lock. This is why the lock comparison precedes installation. The peer conflict produced `ERESOLVE`.
- **Exceptions.** None. No overrides, forced updates or policy bypasses. Weekly Dependabot updates have a seven-day cooldown. The workflow retains daily advisory checks. At inspection, GitHub vulnerability alerts were enabled and automatic security updates were disabled. Settings stayed unchanged. An urgent release would require separate evidence and time-limited maintainer approval for that exact version.

## Native compiler and package decision

**Both engineering gates passed.** Keep the native path. P09 removes a second admission mechanism and a cold runtime warm-up. P10 gives storage exactly one owner. P11 removes the remaining Schema footprint without introducing a runtime or a validation language. P08 remains the matched control.

| Increment | Application additions / deletions | Test additions / deletions | Initial JS raw B | Initial JS gzip B |
|---|---:|---:|---:|---:|
| P08 | — | — | 597,142 | 207,076 |
| P09 | 193 / 204 | 137 / 13 | 597,120 | 207,008 |
| P10 | 121 / 124 | 149 / 70 | 585,492 | 203,048 |
| P11 | 397 / 227 | 123 / 6 | 430,486 | 154,307 |
| P08 to P11 | 711 / 555 | 409 / 89 | −166,656 | −52,769 |

Line counts use `git diff --numstat` for `web/src` and `tests` separately. The explicit decoders cost 156 net application lines across the three PRs. Four startup scripts save 25.5% gzip. Common code stays visible until Schema is gone. No savings from separate source map experiments enter the totals.

### Ownership and failure evidence

- **Compiler admission and cleanup.** Scheduler.run reserves weighted FIFO tickets and releases them in finally. One compiler request owns the signal through reads and worker startup. WorkerClient.run owns termination and timer and handler cleanup for formatting and compilation. An unmount on the control left one formatter, one timer and one manager lock. P09 released all three. Two independent consumers shared one GET. Cancelling one preserved the other and only the last abort released the exclusive waiter. Across 13 matched worker outcomes all ten started workers terminated in each build. Separate probes exercised 16 cleanup outcomes and 50 scheduler admissions.
- **Package operations.** One workspace owns the database connection, including a late open after unmount. The dialog owns its requests. A shared iterator reads up to four files, keeps original order and aborts siblings on failure. Network operations precede the atomic graph transaction. Request and response-body deadlines allow Retry. Closing the workspace suppresses late results. The four unmount probes each observed one close, no orphaned reads and no partial writes on both implementations. The two paths passed 16 package units each. The 78 browser controls and 79 native cases were followed by the extra response-body regression on the integrated branch.
- **Payload validation.** Across 1,695 fixtures on P08 and P11, 535 returned values, 614 false worker guards and 546 exceptions matched on decisions, normalized data and recovery actions. Short domain errors replaced 497 library diagnostics. Existing domain messages matched. The corpus covers projects, settings, links, legacy cache graphs, compiler and standard library metadata, registry, Git and CDN responses, sparse arrays, Blob handles, binary views and versioned worker replies. No source body was requested for malformed Git or CDN metadata. The valid retry succeeded.

### Independent extension exercises

| Change | Owner and observed check |
|---|---|
| New failure | Both forms of a DownloadFailure now reach CompilerTask.perform. A real HTTP 503 regression catches lost Retry ownership. A temporary package action reached resolution, reads and commit with zero writes. TypeScript rejected the unhandled action at the exhaustive Packages.svelte switch. |
| Cancellable step | A manifest step took the required changePackage signal. Aborting it left zero reads and commits. Two shared component reads, a queued exclusive job and a late abort exercised Scheduler.run. Required arguments are type checked. A forgotten signal inside optional I/O still needs a cancellation test. |
| Optional persisted field | Adding a typed pane caption alone compiled and silently lost the value in draft and Share. A typed verifiedAt alone allowed a string at the storage boundary. Checking the field in validEntry retained old and numeric records and blocked invalid writes. A new field needs the domain type, decoder, projection and relevant writers, with missing, malformed and round-trip tests. The complete worker reply test also makes new optional fields visible to TypeScript. |

## Cold navigation through P11

Each table reports medians and ranges in milliseconds. One Chromium context per load, one warm-up per build and profile excluded. The local profile used uncompressed files and ten contexts per build. The limited profile used Node gzip 9 for text, 80 ms latency and 625,000 bytes/s download. The 12 contexts per build covered all six orders twice. The only compiler request on each open was the catalog. No builds or suites ran in parallel with these timings. Other processes on the shared machine remained active.

| Comparison | Local editor | Local Run | Limited editor | Limited Run |
|---|---:|---:|---:|---:|
| Migration | 109.0 (105.6–116.5) | 148.1 (139.4–167.6) | 897.4 (885.5–912.0) | 1,028.3 (1,020.7–1,046.5) |
| P07 | 96.5 (90.2–108.5) | 143.0 (133.9–157.3) | 682.4 (669.2–696.6) | 814.3 (801.0–835.0) |
| P08 | 98.3 (92.9–121.7) | 144.9 (137.8–175.2) | 598.3 (588.5–619.0) | 728.7 (720.3–751.7) |

[Preload samples](preload.jsonl) show 12/12 limited wins for P08 versus P07. The median paired advantage was 86.8 ms. Local timings overlapped.

| Comparison | Local editor | Local Run | Limited editor | Limited Run |
|---|---:|---:|---:|---:|
| Migration | 130.0 (125.2–171.0) | 173.8 (164.0–234.8) | 905.4 (890.0–925.5) | 1,044.5 (1,019.6–1,070.5) |
| P08 | 120.7 (111.4–171.5) | 182.1 (162.7–228.2) | 603.7 (600.8–617.7) | 740.0 (732.2–752.1) |
| P11 | 81.2 (52.8–106.3) | 130.9 (93.6–441.2) | 483.0 (476.0–494.6) | 609.9 (597.9–626.8) |

[Native comparison samples](native.jsonl) show 12/12 limited wins and 9/10 local wins for P11 against P08. The first local P11 sample had a 441.2 ms Run during background disk activity. It remains in the range. No sample fetched compilers or packages.

## Final measurements

The final two comparisons used the same P12 files that were archived, the P11 control and the migration on Linux x64. Node 24.20.0, Playwright 1.57.0 and Chromium 143.0.7499.4 at 1280 × 720, HTTP cache disabled, fresh storage, no CPU throttling. The catalog was byte-identical across sites. The only compiler request on open was its index. The earlier comparisons used the same measurement protocol. Values are encoded and decoded response bodies reported by the browser.

| Build | Page raw B | Page gzip B | JS raw B | JS gzip B | Page / JS requests |
|---|---:|---:|---:|---:|---:|
| Migration | 955,581 | 276,150 | 806,270 | 254,550 | 12 / 7 |
| P07 | 739,441 | 225,729 | 597,142 | 207,076 | 9 / 4 |
| P08 | 739,523 | 225,764 | 597,142 | 207,076 | 9 / 4 |
| P11 | 572,867 | 172,996 | 430,486 | 154,307 | 9 / 4 |
| P12 | 572,309 | 172,788 | 429,928 | 154,098 | 9 / 4 |

The first run put P11 before P12 in the input list. The repeat swapped them. Both runs rotated the order within each profile. Each build had ten local and twelve limited contexts per run after warm-up. Times show median (minimum–maximum) in milliseconds. [First run](final.jsonl) · [Reversed input](confirm.jsonl)

| Trial and build | Local editor | Local Run | Limited editor | Limited Run |
|---|---:|---:|---:|---:|
| Final · Migration | 98.2 (90.4–104.3) | 134.4 (124.3–141.6) | 882.8 (877.4–894.0) | 1,006.9 (1,001.8–1,024.7) |
| Final · P11 | 58.2 (49.8–71.0) | 91.4 (82.5–116.5) | 474.1 (471.4–486.9) | 595.3 (588.4–613.0) |
| Final · P12 | 60.0 (50.0–83.6) | 94.8 (83.8–125.1) | 475.1 (468.4–491.6) | 597.4 (587.8–618.4) |
| Reversed · Migration | 98.6 (92.3–106.1) | 130.9 (124.3–139.3) | 883.5 (875.8–891.2) | 1,008.0 (1,004.9–1,023.6) |
| Reversed · P11 | 55.3 (52.0–63.9) | 91.0 (87.0–99.1) | 476.3 (473.7–478.9) | 597.0 (591.2–600.8) |
| Reversed · P12 | 55.6 (50.3–59.9) | 89.2 (83.8–96.2) | 476.5 (472.9–482.6) | 596.2 (594.6–610.4) |

P12 enabled Run sooner than the migration in all 24 limited pairs and all 20 local pairs. The median paired limited improvement was 409.4 ms in the first run and 410.8 ms in the repeat. The initial local 3.4 ms difference between P11 and P12 changed direction on reversal. Their limited paired medians were within 0.3 ms. The earlier 441.2 ms P11 outlier did not recur in the 20 local samples.

### First Linux SDL2 frame

Each pair used `node --test tests/measure.cjs` on both releases with Nim 2.4.4. The timer starts at the Run click and ends on the expected canvas pixel. Order alternated after every pair. The first five pairs had medians of 2,435 and 2,509 ms. Pair six began with P12. The remaining ten kept alternating.

| Trial | Migration ms | P12 ms |
|---|---:|---:|
| All 16 pairs | 2,604.0 (2,355.0–3,253.0) | 2,577.0 (2,374.0–2,955.0) |
| Migration first | 2,521.5 (2,355.0–3,253.0) | 2,565.5 (2,461.0–2,955.0) |
| P12 first | 2,667.5 (2,463.0–3,228.0) | 2,601.5 (2,374.0–2,897.0) |

P12 displayed the first frame earlier in eight of sixteen pairs. The paired median difference was 6.5 ms in favor of P12. The direction of the median difference changed with the order, and both builds had slower samples in the second session. The machine had variable background activity even with other test runs and builds stopped. There is no consistent evidence here of a compiler speed change.

<details><summary>First-frame samples in pair order, milliseconds</summary>

- Migration · 2435, 2547, 2390, 2463, 2355, 3228, 2898, 2695, 2732, 2551, 2524, 2678, 2519, 2657, 3253, 2840
- P12 · 2589, 2374, 2461, 2547, 2509, 2878, 2751, 2638, 2827, 2896, 2488, 2552, 2542, 2565, 2955, 2897

</details>

To reproduce, use the same release inputs for all three builds and run `node tests/startup.cjs <migration-dist> <P11-dist> <P12-dist>`, then swap the last two arguments. The readiness comparison measures loading and initialization. First frame also includes compilation and the simulated Linux runtime. Hosted compression and physical mobile devices remain unmeasured.

## Release artifact

**Tested source** · [9014a42a9ad4d7796e5f7ab0014dcfc4840ae843](https://github.com/gabbhack/nimplay/commit/9014a42a9ad4d7796e5f7ab0014dcfc4840ae843)

The isolated integration run passed the trusted preflight, clean install, advisory and signature checks, inventory, three policy cases, lint, formatting, strict TypeScript for all three projects, Svelte diagnostics, 31 unit cases, Ruff, both build entry points, 120 focused browser cases, **298 full browser cases**, three upgrade and rollback tests against the published release and a separate unchanged-catalog control. The focused set overlaps the full suite. Live third-party package tests remained opt-in and were omitted. Playwright used local package fixtures. Published registry checks used npm.

The suite covers Nim and Nimony, WASI and Linux, output generation, GUI, Stop, SDK sharing, settings, formatter, package C inputs, private test files, stale tabs, drafts, saved projects, exact package revisions and offline rollback. The original published site came from [gh-pages at 7ab43db](https://github.com/gabbhack/nimplay/tree/7ab43dbfdc08ac108c0b3e60c93adbcc5edd08b5), deployed from master `5d72db4`. No Nim bridge source changed. Compatible compiler inputs were copied into separate worktrees and checked against the same catalog.

| Local item | SHA-256 |
|---|---|
| `nimplay-site.tar` · 563,169,280 bytes | `dbcdb406cc553e723f2d92b79e9eee56f0f4a96995a82048472cd1a8049eb3bc` |
| `dist-files.sha256` · 347 files | `8fe89f8893c9a9d18df5a1c9f1901c155e7892d537e68bce9d0c8237d6b76253` |
| `sbom.json` · outside the site | `4bd69080d309c72118320822d878afe0e8c25301964c88a9fa7f7b6995fde1f0` |
| `rollback-7ab43db.tar` · 351 files | `8fbaa10e718311c3317839f09ba1b61763f52ac706466c9633f33e99071f7883` |
| Compiler catalog | `db02e7ca9720f5b79eada675c4c4d012af87180a00a7a8139596091d7e61baa9` |
| Service worker revision | `29b9cccb90825d31b8d77e29eff09015be270ac217d659cbc611b124abdaf327` |

- The local site contains 562,865,339 bytes in regular files. Verified 33 Nim and two Nimony releases, 167 distinct component sizes and hashes, 10,188 standard library index entries and 663 packed Nimony entries. Both workers retain classic `importScripts`. Verified notices and licenses, 13 source checksums and the reassembled Linux kernel source digest.
- `nimble frontend` and `python3 tools/build.py index` followed by `npm run build` produced the same service worker file. All 15 shell hashes and the worker revision matched. The shell went from 18 files and 1,754,629 bytes to 15 files and 1,313,049 bytes. The two P12 heads produced byte-identical site archives.
- The archive command was `tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf nimplay-site.tar -C dist .`. Every archived file matched its digest. Both the built site and tar digest were checked again after testing. The rollback archive matches all files from the previous release.

**Maintainer handoff.** Keep the prior complete release available. Review the npm bootstrap and resolve the blocked merge sequence before cutover. After an upstream merge, retarget the next PR, verify its incremental diff and rerun checks and review for changed heads. Publish only the exact verified site. A rebuild with a different development compiler revision or digest needs its own verification. No merge, deployment or cutover was performed.
