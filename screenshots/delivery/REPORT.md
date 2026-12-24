# NimPlay engineering evidence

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
