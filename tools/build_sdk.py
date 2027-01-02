"""Assemble an unsigned, self-contained NimPlay SDK candidate from the built site."""

import argparse
import base64
import gzip
import hashlib
import json
import os
import re
import shutil
import tempfile
import textwrap
from html import escape
from pathlib import Path
from urllib.parse import urlsplit

import wasi
from build import run
from common import BUILD, ROOT, artifact_path, verify_component

DIST = ROOT / 'dist'
COMPILERS = DIST / 'compilers'
BIN = ROOT / 'node_modules/.bin'
VERSION = re.compile(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}')
BRIDGES = ('webnim.nim', 'no_spawn.c', 'wasi.js', 'wasi_main.c', 'wasi_syscall.h')


def catalog(release):
    # Keep the run-only allowlist independent of the editor catalog.
    shared = {}
    entries = []
    for spec in json.loads((COMPILERS / 'index.json').read_bytes()):
        if spec['engine'] != 'Nim' or 'revision' in spec:
            continue
        version = spec['version']
        if not VERSION.fullmatch(version) or spec['id'] != version:
            raise SystemExit(f'Invalid stable Nim version: {version}')
        files = {}
        for name in ('nim.js', 'nim.data', 'nim.wasm', *wasi.FILES):
            info = spec['files'][name]
            expected = {'sha256': info['sha256'], 'size': info['size']}
            if name in wasi.FILES:
                expected['folder'] = 'wasi'
                expected = shared.setdefault(name, expected)
            if info != expected:
                raise SystemExit(f'Unexpected compiler component: Nim {version} {name}')
            files[name] = info
        entry = {k: spec[k] for k in ('id', 'engine', 'version', 'bridgeVersion', 'packageC') if k in spec}
        entries.append(dict(entry, files=files, formats=[]))

    entries.sort(key=lambda e: tuple(map(int, e['version'].split('.'))), reverse=True)
    if release:
        pins = (ROOT / 'tools/nim.sha256').read_text().splitlines()
        expected = {line.split('/nim-')[1].split('-')[0] for line in pins}
        if {entry['version'] for entry in entries} != expected:
            raise SystemExit('SDK release requires every stable version pinned in tools/nim.sha256')
    run(
        'node',
        '--input-type=module',
        '-e',
        """import {readFileSync} from 'node:fs'
           import {readSdkCatalog} from './web/src/infrastructure/catalog.ts'
           readSdkCatalog(JSON.parse(readFileSync(0, 'utf8')))""",
        input=json.dumps(entries).encode(),
    )
    return entries


def artifacts(site, entries):
    files = {}
    for entry in entries:
        for name, info in entry['files'].items():
            digest = info['sha256']
            path = artifact_path(name, digest)
            if path in files:
                if files[path]['size'] != info['size']:
                    raise SystemExit(f'Conflicting sizes for {path}')
                continue
            source = DIST / path
            verify_component(source, info)
            target = site / path
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.link(source, target)
            except OSError:
                shutil.copyfile(source, target)
            files[path] = {'path': path, 'size': info['size'], 'sha256': digest}
    return [files[path] for path in sorted(files)]


def support_files(versions):
    paths = [
        'LICENSE',
        *(f'compilers/{v}/copying.txt' for v in versions),
        *(f'compilers/wasi/{name}' for name in wasi.NOTICES),
        *(f'compilers/wasi/wasi-libc/{name}' for name in wasi.LIBC_NOTICES),
    ]
    return {Path('licenses') / path: DIST / path for path in paths} | {
        Path('sources/src') / name: ROOT / 'src' / name for name in BRIDGES
    }


def bundle(entry, output, meta, *args):
    run(
        BIN / 'esbuild',
        entry,
        '--bundle',
        '--platform=browser',
        '--format=iife',
        '--minify',
        '--log-level=warning',
        f'--outfile={output}',
        f'--metafile={meta}',
        *args,
    )
    outputs = json.loads(meta.read_bytes())['outputs']
    if len(outputs) != 1 or next(iter(outputs.values()))['imports']:
        raise SystemExit(f'{entry} must be a self-contained script')
    data = output.read_bytes()
    if re.search(rb'\b(importScripts|import|eval|new Function)\s*\(|/workers/[^"]+\.ts\b', data):
        raise SystemExit(f'Unexpected script loader in {entry}')
    return data


def declarations(tmp, dest):
    run(
        BIN / 'tsc',
        'web/src/sdk/types.ts',
        '--target',
        'ESNext',
        '--module',
        'ESNext',
        '--moduleResolution',
        'Bundler',
        '--strict',
        '--exactOptionalPropertyTypes',
        '--declaration',
        '--emitDeclarationOnly',
        '--rootDir',
        'web/src',
        '--outDir',
        tmp,
    )
    body = (tmp / 'sdk/types.d.ts').read_text()
    if re.search(r"""\bimport\b|\bfrom\s*['"]|///\s*<reference|\bexport\s+(?!interface\b|type\b)""", body):
        raise SystemExit('SDK declarations must contain only standalone public types')
    (dest / 'nimplay.min.d.ts').write_text(
        'declare namespace NimPlay {\n'
        + textwrap.indent(body, '  ')
        + '}\ndeclare const NimPlay: NimPlay.API\ninterface Window {\n  readonly NimPlay?: NimPlay.API | undefined\n}\n'
    )


def tag(src, integrity):
    return f'''<script src="{escape(src)}"
        integrity="{integrity}"
        crossorigin="anonymous"
        referrerpolicy="no-referrer"></script>'''


def example(dest, release):
    integrity = release['integrity']
    snippet = tag(release['url'], integrity)
    (dest / 'snippet.txt').write_text(snippet)
    origin = urlsplit(release['url']).netloc
    versions = release['nimVersions']
    (dest / 'index.html').write_text(
        f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NimPlay SDK {release['version']}</title>
<main>
<h1>NimPlay SDK {release['version']}</h1>
<p>Run Nim in the browser. The compiler downloads on the first run.</p>
<h2>Try Nim {versions[0]}</h2>
{tag('./nimplay.min.js', integrity)}
<pre><code>echo "Hello, ", stdin.readLine(), "!"</code></pre>
<label>Name <input id="name" value="World"></label>
<button id="run" disabled>Run</button>
<button id="stop" disabled>Stop</button>
<pre id="output" aria-live="polite">Loading NimPlay…</pre>
<h2>Add the SDK to your page</h2>
<p>Check the signed release before installing or updating. Keep the URL and integrity hash together.</p>
<pre><code id="snippet">{escape(snippet)}</code></pre>
<button id="copy">Copy</button> <span id="status" role="status"></span>
<p>{release['size']:,} bytes ({release['gzipSize']:,} bytes with gzip).
<a href="./example.js">Example source</a> · <a href="./nimplay.min.d.ts">TypeScript declarations</a> ·
<a href="./release.json">Release details</a> · <a href="./SHA256SUMS">Checksums</a></p>
<h2>Content Security Policy</h2>
<p>Allow the SDK hash, WebAssembly, Blob workers and compiler downloads in your existing policy.</p>
<pre><code>script-src 'self' '{integrity}' 'wasm-unsafe-eval';
worker-src blob:;
connect-src https://{escape(origin)};</code></pre>
<h2>Supported Nim versions</h2>
<p>{', '.join(versions)}</p>
</main>
<script src="./example.js"></script>
</html>
""",
        encoding='utf-8',
    )
    (dest / 'example.js').write_text(EXAMPLE.replace('NIM_VERSION', versions[0]), encoding='utf-8')


EXAMPLE = r"""const output = document.querySelector('#output')
const run = document.querySelector('#run')
const stop = document.querySelector('#stop')

document.querySelector('#copy').onclick = async () => {
  const status = document.querySelector('#status')
  try {
    await navigator.clipboard.writeText(document.querySelector('#snippet').textContent)
    status.textContent = 'Copied'
  } catch {
    status.textContent = 'Select and copy the script tag above.'
  }
}

if (!window.NimPlay) {
  output.textContent = 'NimPlay could not load.'
} else {
  const nim = window.NimPlay.createNim({ version: 'NIM_VERSION' })
  output.textContent = ''
  run.disabled = false
  stop.onclick = () => nim.stop()
  run.onclick = async () => {
    run.disabled = true
    stop.disabled = false
    try {
      const result = await nim.run('echo "Hello, ", stdin.readLine(), "!"', {
        stdin: document.querySelector('#name').value + '\n',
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
"""


def build(tmp, version, base, release):
    entries = catalog(release)
    site = tmp / 'site'
    dest = site / 'sdk' / version
    dest.mkdir(parents=True)
    versions = [entry['version'] for entry in entries]
    for path, source in support_files(versions).items():
        (dest / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest / path)
    declarations(tmp, dest)
    worker = bundle(
        'web/src/workers/worker.ts', tmp / 'worker.js', tmp / 'worker.json', '--define:self.headless=true'
    )
    # The catalog and the worker exceed esbuild-wasm's CLI argument buffer.
    constants = tmp / 'constants.js'
    constants.write_text(
        f'export const __NIMPLAY_CATALOG__ = {json.dumps(entries, sort_keys=True)};\n'
        f'export const __NIMPLAY_WORKER__ = {json.dumps(worker.decode())};\n'
    )
    data = bundle(
        'web/src/sdk/v1.ts',
        dest / 'nimplay.min.js',
        tmp / 'sdk.json',
        '--global-name=NimPlay',
        f'--banner:js=/*! NimPlay SDK {version} */',
        '--define:import.meta.url=undefined',
        '--define:__NIMPLAY_SDK__=true',
        f'--inject:{constants}',
    )
    info = {
        'version': version,
        'commit': run('git', 'rev-parse', 'HEAD', capture_output=True, text=True).stdout.strip(),
        'url': f'{base}sdk/{version}/nimplay.min.js',
        'integrity': 'sha384-' + base64.b64encode(hashlib.sha384(data).digest()).decode('ascii'),
        'size': len(data),
        'gzipSize': len(gzip.compress(data, mtime=0)),
        'nimVersions': versions,
        'artifacts': artifacts(site, entries),
    }
    (dest / 'release.json').write_text(json.dumps(info, indent=2) + '\n')
    example(dest, info)
    with (dest / 'SHA256SUMS').open('w') as sums:
        for path in sorted(site.rglob('*')):
            if path.is_file() and path.name != 'SHA256SUMS':
                if path.stat().st_size == 0:
                    raise SystemExit(f'Empty SDK file: {path}')
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                sums.write(f'{digest}  {path.relative_to(site).as_posix()}\n')

    output = BUILD / 'sdk-site'
    if output.exists():
        shutil.rmtree(output)
    site.rename(output)
    print(f'SDK {version} · {len(entries)} Nim versions · {info["size"]} bytes · {info["integrity"]}')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--version', required=True)
    cli.add_argument('--public-base', required=True)
    cli.add_argument('--release', action='store_true', help='require all pinned Nim releases')
    args = cli.parse_args()
    if not VERSION.fullmatch(args.version):
        cli.error('--version must be X.Y.Z')
    # Use the browser URL parser so the signed URL can't change when copied into HTML.
    valid = run(
        'node',
        '-p',
        """const raw = process.argv[1]
           const url = URL.canParse(raw) && new URL(raw)
           url && url.protocol === 'https:' && raw.endsWith('/') && url.origin + url.pathname === raw""",
        '--',
        args.public_base,
        capture_output=True,
    )
    if valid.stdout.strip() != b'true':
        cli.error(
            '--public-base must be a canonical HTTPS directory URL ending in / without credentials, query or fragment'
        )
    BUILD.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as directory:
        build(Path(directory), args.version, args.public_base, args.release)
