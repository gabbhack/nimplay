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
from build import metadata, run
from common import BUILD, ROOT

DIST = ROOT / 'dist'
COMPILERS = DIST / 'compilers'
BIN = ROOT / 'node_modules/.bin'
VERSION = re.compile(r'(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}')
BRIDGES = ('webnim.nim', 'no_spawn.c', 'wasi.js', 'wasi_main.c', 'wasi_syscall.h')


def catalog(release, compilers=COMPILERS):
    # Reconstruct the run-only file list from fixed paths before trusting the index.
    shared = {
        name: {**info, 'folder': 'wasi'} for name, info in metadata(compilers / 'wasi', wasi.FILES).items()
    }
    entries = []
    for spec in json.loads((compilers / 'index.json').read_bytes()):
        if spec['engine'] != 'Nim' or 'revision' in spec:
            continue
        version = spec['version']
        if not VERSION.fullmatch(version) or spec['id'] != version:
            raise SystemExit(f'Invalid stable Nim version: {version}')
        files = metadata(compilers / version, ('nim.js', 'nim.data', 'nim.wasm')) | shared
        for name, info in files.items():
            if spec['files'].get(name) != info:
                raise SystemExit(f'Unexpected compiler component: Nim {version} {name}')
        entry = {k: spec[k] for k in ('id', 'engine', 'version', 'bridgeVersion', 'packageC') if k in spec}
        entries.append(dict(entry, files=files, formats=[]))

    entries.sort(key=lambda e: tuple(map(int, e['version'].split('.'))), reverse=True)
    if release:
        pins = (ROOT / 'tools/nim.sha256').read_text().splitlines()
        expected = {line.split('/nim-')[1].split('-')[0] for line in pins}
        if {entry['version'] for entry in entries} != expected:
            raise SystemExit('SDK release requires every stable version pinned in tools/nim.sha256')
    validate_catalog(entries)
    return entries


def validate_catalog(entries, *, editor=False):
    run(
        'node',
        '--input-type=module',
        '-e',
        """import {readFileSync} from 'node:fs'
           import {readCatalog, readSdkCatalog} from './web/src/infrastructure/catalog.ts'
           const read = process.argv[1] === 'editor' ? readCatalog : readSdkCatalog
           read(JSON.parse(readFileSync(0, 'utf8')))""",
        'editor' if editor else 'sdk',
        input=json.dumps(entries).encode(),
        capture_output=editor,
    )


def artifacts(entries):
    files = {}
    for entry in entries:
        for name, info in entry['files'].items():
            digest = info['sha256']
            path = f'artifacts/sha256/{digest}/{name}'
            item = {'path': path, 'size': info['size'], 'sha256': digest}
            if files.setdefault(path, item) != item:
                raise SystemExit(f'Conflicting SDK component size: {path}')
    return [files[path] for path in sorted(files)]


def copy_artifacts(site, entries):
    for entry in entries:
        for name, info in entry['files'].items():
            target = site / 'artifacts/sha256' / info['sha256'] / name
            if target.exists():
                continue
            source = COMPILERS / info.get('folder', entry['version']) / name
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.link(source, target)
            except OSError:
                shutil.copyfile(source, target)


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


def sri(data):
    return 'sha384-' + base64.b64encode(hashlib.sha384(data).digest()).decode('ascii')


def tag(src, integrity, *, artifacts=None, version=None):
    options = ''
    if artifacts:
        options += f'\n        data-artifacts="{escape(artifacts)}"'
    if version:
        options += f'\n        data-version="{version}"'
    return f'''<script {'defer ' if version else ''}src="{escape(src)}"
        integrity="{integrity}"
        crossorigin="anonymous"{options}
        referrerpolicy="no-referrer"></script>'''


def examples(release):
    script = EXAMPLE.replace('NIM_VERSION', release['nimVersions'][0])
    yield 'example.js', script
    split = release['artifactBase'] != release['publicBase'] + 'artifacts/sha256/'
    yield from demos(release, script, release['artifactBase'] if split else None)
    if split:
        yield from demos(release, script, None, portable=True)


def demos(release, script, artifacts, portable=False):
    version = release['version']
    versions = release['nimVersions']
    origin = "'self'" if portable else 'https://' + escape(urlsplit(release['artifactBase']).netloc)
    prefix = 'portable-' if portable else ''
    note = '<p>Copy this tag to a page at the root of your complete mirror.</p>' if portable else ''
    for embed in (False, True):
        info = release['embed'] if embed else release
        name = 'Embed' if embed else 'SDK'
        filename = 'nimplay-embed.min.js' if embed else 'nimplay.min.js'
        connect = "'self' " + origin if embed and not portable else origin
        options = dict(integrity=info['integrity'], artifacts=artifacts, version=info.get('defaultVersion'))
        snippet = tag(f'./sdk/{version}/{filename}' if portable else info['url'], **options)
        yield prefix + ('embed-snippet.txt' if embed else 'snippet.txt'), snippet
        yield (
            prefix + 'embed.html' if embed else ('portable.html' if portable else 'index.html'),
            f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NimPlay {name} {version}</title>
<main>
<h1>NimPlay {name} {version}</h1>
<p>Run Nim in the browser. The compiler downloads on the first run.</p>
<h2>Try Nim {versions[0]}</h2>
{tag('./' + filename, **options)}
{EMBED_DEMO if embed else SDK_DEMO}
<h2>Add NimPlay {name} to your page</h2>
<p>Check the signed release before installing or updating. Keep the URL and integrity hash together.</p>{note}
<pre><code id="snippet">{escape(snippet)}</code></pre>
<button id="copy">Copy</button> <span id="status" role="status"></span>
<p>{info['size']:,} bytes ({info['gzipSize']:,} bytes with gzip).
<a href="./example.js">Example source</a> · <a href="./nimplay.min.d.ts">SDK declarations</a> ·
<a href="./release.json">Release details</a> · <a href="./SHA256SUMS">Checksums</a></p>
<h2>Content Security Policy</h2>
<p>Allow the script hash, WebAssembly, Blob workers and compiler downloads in your existing policy.</p>
<pre><code>script-src '{info['integrity']}' 'wasm-unsafe-eval';
worker-src blob:;
connect-src {connect};</code></pre>
<p>To host this demo, also allow <code>'{sri(script.encode())}'</code> for <code>example.js</code> in <code>script-src</code>.</p>
<h2>Supported Nim versions</h2>
<p>{', '.join(versions)}</p>
</main>
{tag('./example.js', sri(script.encode()))}
</html>
""",
        )


EMBED_DEMO = """<pre><code class="language-nim">echo 42</code></pre>
<nim-play editable>
  <pre><code>echo "Hello, ", stdin.readLine(), "!"</code></pre>
  <template data-stdin>World&#10;</template>
</nim-play>"""

SDK_DEMO = """<pre><code>echo "Hello, ", stdin.readLine(), "!"</code></pre>
<label>Name <input id="name" value="World"></label>
<button id="run" disabled>Run</button>
<button id="stop" disabled>Stop</button>
<pre id="output" aria-live="polite">Loading NimPlay…</pre>"""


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

if (run && !window.NimPlay) {
  output.textContent = 'NimPlay could not load.'
} else if (run) {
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


def banner(version, entries, playground=None):
    # Bind the signed catalog and editor destination to the exact script, including offline verification.
    digest = hashlib.sha256(json.dumps([entries, playground], sort_keys=True).encode()).hexdigest()
    return f'/*! NimPlay {"Embed" if playground else "SDK"} {version} {digest} */'


def script_info(data, url, *, gzip_size=None):
    if gzip_size is None:
        gzip_size = len(gzip.compress(data, compresslevel=9, mtime=0))
    return {
        'url': url,
        'integrity': sri(data),
        'size': len(data),
        'gzipSize': gzip_size,
    }


def manifest(dest, version, bases, commit, entries, *, sdk_gzip_size=None, embed_gzip_size=None):
    prefix = f'{bases["publicBase"]}sdk/{version}/'
    sdk = (dest / 'nimplay.min.js').read_bytes()
    embed = (dest / 'nimplay-embed.min.js').read_bytes()
    if not sdk.startswith(banner(version, entries).encode()) or not embed.startswith(
        banner(version, entries, bases['playgroundBase']).encode()
    ):
        raise SystemExit('Unexpected SDK or Embed build inputs.')
    return {
        'schema': 2,
        'version': version,
        'commit': commit,
        **bases,
        **script_info(sdk, prefix + 'nimplay.min.js', gzip_size=sdk_gzip_size),
        'embed': {
            **script_info(embed, prefix + 'nimplay-embed.min.js', gzip_size=embed_gzip_size),
            'defaultVersion': entries[0]['version'],
        },
        'nimVersions': [entry['version'] for entry in entries],
        'catalog': entries,
        'artifacts': artifacts(entries),
    }


def build(tmp, version, bases, release):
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
    runtime = bundle('web/src/workers/runtime.ts', tmp / 'runtime.js', tmp / 'runtime.json')
    # The catalog and the worker exceed esbuild-wasm's CLI argument buffer.
    constants = tmp / 'constants.js'
    constants.write_text(
        f'export const __NIMPLAY_CATALOG__ = {json.dumps(entries, sort_keys=True)};\n'
        f'export const __NIMPLAY_RUNTIME__ = {json.dumps(runtime.decode())};\n'
        f'export const __NIMPLAY_WORKER__ = {json.dumps(worker.decode())};\n'
    )
    flags = ('--define:import.meta.url=undefined', '--define:__NIMPLAY_SDK__=true', f'--inject:{constants}')
    bundle(
        'web/src/sdk/v1.ts',
        dest / 'nimplay.min.js',
        tmp / 'sdk.json',
        '--global-name=NimPlay',
        f'--banner:js={banner(version, entries)}',
        *flags,
    )
    playground = bases['playgroundBase']
    bundle(
        'web/src/embed/index.ts',
        dest / 'nimplay-embed.min.js',
        tmp / 'embed.json',
        f'--banner:js={banner(version, entries, playground)}',
        f'--define:__NIMPLAY_DEFAULT_VERSION__={json.dumps(versions[0])}',
        f'--define:__NIMPLAY_PLAYGROUND_BASE__={json.dumps(playground)}',
        *flags,
    )
    commit = run('git', 'rev-parse', 'HEAD', capture_output=True, text=True).stdout.strip()
    info = manifest(dest, version, bases, commit, entries)
    copy_artifacts(site, entries)
    (dest / 'release.json').write_text(json.dumps(info, indent=2) + '\n')
    for path, content in examples(info):
        (dest / path).write_text(content, encoding='utf-8')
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
    print(f'Embed {version} · {info["embed"]["size"]} bytes · {info["embed"]["integrity"]}')


def canonical_bases(*bases, loopback=False):
    # Use the browser URL parser so signed URLs cannot change when copied into HTML.
    valid = run(
        'node',
        '-p',
        """process.argv.slice(2).every(raw => {
             const url = URL.canParse(raw) && new URL(raw)
             return url && (url.protocol === 'https:' || (process.argv[1] === 'local' && url.protocol === 'http:' &&
                       ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) && raw.endsWith('/') && url.origin + url.pathname === raw
           })""",
        '--',
        'local' if loopback else 'https',
        *bases,
        capture_output=True,
    )
    return valid.stdout.strip() == b'true'


def destinations(cli):
    cli.add_argument('--version', required=True)
    cli.add_argument('--public-base', required=True)
    cli.add_argument('--artifact-base')
    cli.add_argument('--playground-base')
    args = cli.parse_args()
    if not VERSION.fullmatch(args.version):
        cli.error('--version must be X.Y.Z')
    bases = {
        'publicBase': args.public_base,
        'artifactBase': args.public_base + 'artifacts/sha256/'
        if args.artifact_base is None
        else args.artifact_base,
        'playgroundBase': args.public_base if args.playground_base is None else args.playground_base,
    }
    if not canonical_bases(*bases.values()):
        cli.error(
            'All bases must be canonical HTTPS directory URLs ending in / without credentials, query or fragment'
        )
    if not bases['artifactBase'].endswith('/artifacts/sha256/'):
        cli.error('--artifact-base must end in /artifacts/sha256/')
    return args, bases


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--release', action='store_true', help='require all pinned Nim releases')
    args, bases = destinations(cli)
    BUILD.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as directory:
        build(Path(directory), args.version, bases, args.release)


if __name__ == '__main__':
    main()
