"""Assemble the static site and hash its final offline files."""

import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import build_sdk
import linux_notices
import release_sdk
import wasi
from build import metadata, run
from common import BUILD, ROOT
from linux import LAYERS as LINUX_LAYERS
from nimony import TOOLS as NIMONY_TOOLS


def offline_files(site, *, external_wabt):
    paths = [
        'index.html',
        'manifest.webmanifest',
        'compilers/index.json',
        'compilers/fflate.js',
    ]
    if not external_wabt:
        paths.append('compilers/wabt/wabt.js')
    for folder in ('assets', 'codemirror'):
        paths.extend(
            path.relative_to(site).as_posix() for path in (site / folder).rglob('*') if path.is_file()
        )
    files = {}
    for path in sorted(paths):
        digest = hashlib.sha256((site / path).read_bytes()).digest()
        files[path] = 'sha256-' + base64.b64encode(digest).decode()
    return files


def offline_header(script):
    return f'const revision = "{hashlib.sha256(script).hexdigest()}";'.encode()


def offline(site, external_wabt=None):
    files = offline_files(site, external_wabt=bool(external_wabt))
    script = (
        f'const files = {json.dumps(files, indent=2)};\n'
        f'const externalWabt = {json.dumps(external_wabt)};\n' + (ROOT / 'src/offline.js').read_text()
    ).encode()
    (site / 'sw.js').write_bytes(offline_header(script) + b'\n' + script)


def verify_vite_base(site, base):
    # Vite inlines this URL independently in the editor and the formatter worker.
    def read(chunk):
        paths = list(site.glob(f'assets/{chunk}-*.js'))
        if len(paths) != 1:
            raise ValueError(f'Expected one {chunk} js asset')
        script = paths[0].read_text()
        if base:
            matches = any(f'{quote}{base}{quote}' in script for quote in ('"', "'", '`'))
        else:
            matches = '/artifacts/sha256/' not in script
        if not matches:
            raise ValueError(f'Rebuild {chunk} with the same NIMPLAY_ARTIFACT_BASE as the site')
        return script

    read('format-worker')
    return read('index')


def verify_vite_wabt(script, pin, *, remote):
    # Check the literal metadata pair, including when a second digest survives in the CDN URL.
    pins = re.findall(r"""\{size:(\d+),sha256:["'`]([a-f0-9]{64})["'`]\}""", script)
    # Older split bundles concatenate the digest and "/wabt.js" instead of folding the suffix.
    urls = re.findall(r"""["'`]([a-f0-9]{64})(?:["'`]\+["'`])?/wabt\.js["'`]""", script)
    expected = pin['sha256']
    if pins != [(str(pin['size']), expected)] or urls != ([expected] if remote else []):
        raise ValueError('Inconsistent WABT pin in the editor bundle')


def build():
    public = ROOT / 'public'
    base = os.environ.get('NIMPLAY_ARTIFACT_BASE')
    sources = os.environ.get('NIMPLAY_SOURCE_BASE')
    if base is not None or sources is not None:
        regular_files(public)
        if not base or not sources:
            raise ValueError('Set both NIMPLAY_ARTIFACT_BASE and NIMPLAY_SOURCE_BASE for a split build')
    dest = ROOT / 'dist'
    editor = verify_vite_base(dest, base)
    if not base:
        validate_editor_catalog(json.loads((public / 'compilers/index.json').read_bytes()))
    for name in ('compilers', 'codemirror'):
        shutil.copytree(public / name, dest / name, dirs_exist_ok=True)
    # Vite pins the installed WABT package, which can be newer than the cached compiler catalog.
    wasi.build_wabt(dest / 'compilers/wabt')
    verify_vite_wabt(editor, metadata(dest / 'compilers/wabt', ['wabt.js'])['wabt.js'], remote=bool(base))
    shutil.copy(ROOT / 'LICENSE', dest)
    with (dest / 'THIRD-PARTY-NOTICES.md').open('a', encoding='utf-8') as notices:
        notices.write('\n\n## Nim 2.4.4 standard library (share dictionary)\n\n')
        notices.write((ROOT / 'web/share-v1.LICENSE.txt').read_text(encoding='utf-8'))
    (dest / 'assets').mkdir(exist_ok=True)
    for name in ('CNAME', 'manifest.webmanifest', 'assets/logo.svg', 'assets/logo_bw.png'):
        shutil.copy(public / name, dest / name)
    for name in (
        'codemirror/lib/codemirror.js',
        'codemirror/mode/nim/nim.js',
        'codemirror/lib/codemirror.css',
        'compilers/fflate.js',
    ):
        path = dest / name
        source = path.read_bytes()
        header = b''.join(source.splitlines(keepends=True)[:2]) if name.endswith('/codemirror.js') else b''
        # Stdin keeps CodeMirror's top-level `this` out of the project's ES module scope.
        output = subprocess.check_output(
            [ROOT / 'node_modules/.bin/esbuild', '--minify', f'--loader={path.suffix[1:]}'],
            input=source,
        )
        path.write_bytes(header + output)
    offline(dest)

    if base:
        split(dest, BUILD, base, sources)


def regular_files(root):
    paths = set()
    for path in root.rglob('*'):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError(f'Unexpected link or special file: {path}')
        if path.is_file():
            paths.add(path.relative_to(root).as_posix())
    return paths


def page_files(entries, paths, linux_pins):
    allowed = {
        'index.html',
        'manifest.webmanifest',
        'CNAME',
        'LICENSE',
        'THIRD-PARTY-NOTICES.md',
        'assets/logo.svg',
        'assets/logo_bw.png',
        'codemirror/lib/codemirror.js',
        'codemirror/lib/codemirror.css',
        'codemirror/mode/nim/nim.js',
        'compilers/index.json',
        'compilers/fflate.js',
        'compilers/LICENSE-fflate',
        'compilers/wabt/LICENSE-wabt',
        'compilers/nimpretty/manifest.json',
        *(
            f'compilers/nimpretty/{name}'
            for name in ['copying.txt', 'LICENSE-emscripten', 'LICENSE-musl', 'LICENSE-nimony']
        ),
        *(f'compilers/wasi/{name}' for name in wasi.NOTICES),
        *(f'compilers/wasi/wasi-libc/{name}' for name in wasi.LIBC_NOTICES),
    }
    for entry in entries:
        license_file = 'copying.txt' if entry['engine'] == 'Nim' else 'license.txt'
        allowed.add(f'compilers/{entry["id"]}/{license_file}')
    for chunk in ('index', 'format-worker', 'worker', 'workspace', 'share-v1'):
        for ext in ('js', 'css') if chunk == 'index' else ('js',):
            matches = [p for p in paths if re.fullmatch(rf'assets/{chunk}-[a-zA-Z0-9_-]+\.{ext}', p)]
            if len(matches) != 1:
                raise ValueError(f'Expected one {chunk} {ext} asset')
            allowed.update(matches)
    for name in (
        'THIRD-PARTY-NOTICES.txt',
        'linux.sha256',
        'linux-sources.sha256',
        'libglvnd-LICENSE',
        'unkernel-LICENSE',
        'unkernel-LICENSE-MIT',
        'unkernel-THIRD-PARTY.md',
        'wland-LICENSE',
    ):
        allowed.add('compilers/linux/' + name)
    for line in linux_pins.splitlines():
        archive = Path(line.split()[2])
        allowed.add('compilers/linux/' + archive.name + ('.plist' if archive.suffix == '.xbps' else '.txt'))
    return allowed


def validate_editor_catalog(entries):
    try:
        build_sdk.validate_catalog(entries, editor=True)
    except subprocess.CalledProcessError as error:
        raise ValueError(f'Invalid editor catalog: {error.stderr.decode().strip()}') from error
    frontends = {
        'Nim': {'nim.js', 'nim.data', 'nim.wasm'},
        'Nimony': {'stdlib.gz'}
        | {Path(tool).name + ext for tool in (*NIMONY_TOOLS, 'lengc') for ext in ('.js', '.wasm')},
    }
    for entry in entries:
        files = entry['files']
        local = {name for name, pin in files.items() if 'folder' not in pin and 'layer' not in pin}
        if not frontends[entry['engine']] <= local:
            raise ValueError(f'Invalid compiler frontend: {entry["id"]}')
        if entry['engine'] != 'Nim':
            continue
        shared = {name for name, pin in files.items() if pin.get('folder') == 'wasi'}
        if shared != set(wasi.FILES) or any('layer' in files[name] for name in shared):
            raise ValueError(f'Invalid WASI manifest: {entry["id"]}')


def catalog_paths(compilers, entries):
    validate_editor_catalog(entries)
    paths = {}
    layers = {name: layer for layer, names in LINUX_LAYERS.items() for name in names}

    def include(folder, files):
        for name, info in files.items():
            source = info.get('folder', folder)
            if not all(re.fullmatch(r'[\w-][\w.-]*', part, re.ASCII) for part in (name, source)):
                raise ValueError(f'Unexpected component path: {source}/{name}')
            relative = f'{source}/{name}'
            pin = {'size': info['size'], 'sha256': info['sha256']}
            if paths.setdefault(relative, pin) != pin:
                raise ValueError(f'Conflicting metadata for {relative}')

    for entry in entries:
        folder = entry['id']
        include(folder, entry['files'])
        # The editor takes shared layers from the first Linux-capable entry, not their union.
        if entry['engine'] == 'Nim':
            assets = entry.get('linux')
            if (
                not isinstance(assets, dict)
                or assets.keys() != layers.keys()
                or any(
                    not isinstance(pin, dict)
                    or pin.keys() != {'size', 'sha256', 'layer'}
                    or pin['layer'] != layers[name]
                    for name, pin in assets.items()
                )
            ):
                raise ValueError(f'Invalid Linux manifest: {folder}')
            include('linux', assets)
        elif 'linux' in entry:
            raise ValueError(f'Unexpected Linux manifest: {folder}')
    formatter = json.loads((compilers / 'nimpretty/manifest.json').read_bytes())['files']
    if set(formatter) != {'nimpretty.js', 'nimpretty.wasm'} or any(
        'folder' in item for item in formatter.values()
    ):
        raise ValueError('Incomplete formatter manifest')
    include('nimpretty', formatter)
    return paths


def components(compilers, entries):
    paths = catalog_paths(compilers, entries)
    for entry in entries:
        folder = entry['id']
        package = json.loads((compilers / folder / 'package.json').read_bytes())
        if any(entry['files'].get(name) != pin for name, pin in package['files'].items()):
            raise ValueError(f'Incomplete compiler manifest: {folder}')
    paths['wabt/wabt.js'] = metadata(ROOT / 'node_modules/wabt', ['index.js'])['index.js']
    objects = {}
    for relative, pin in paths.items():
        path = compilers / relative
        if not path.is_file() or metadata(path.parent, [path.name])[path.name] != pin:
            raise ValueError(f'Invalid component: {relative}')
        objects[f'artifacts/sha256/{pin["sha256"]}/{path.name}'] = path
    for item in build_sdk.artifacts(build_sdk.catalog(False, compilers)):
        if item['path'] not in objects:
            raise ValueError(f'Missing editor object: {item["path"]}')
    return paths, objects


def split(site, output, base, source_base):
    if not build_sdk.canonical_bases(base, loopback=True) or not base.endswith('/artifacts/sha256/'):
        raise ValueError('Expected a canonical artifact directory ending in /artifacts/sha256/')
    if not build_sdk.canonical_bases(source_base):
        raise ValueError('Expected a canonical HTTPS source release directory')
    paths = regular_files(site)
    editor = verify_vite_base(site, base)
    compilers = site / 'compilers'
    entries = json.loads((compilers / 'index.json').read_bytes())
    local, objects = components(compilers, entries)
    allowed = page_files(entries, paths, (ROOT / 'tools/linux.sha256').read_text())
    verify_vite_wabt(editor, local['wabt/wabt.js'], remote=True)
    linux = compilers / 'linux'
    archives = linux_notices.verified_sources(linux / 'sources')
    excluded = {
        'sw.js',
        'compilers/linux/index.html',
        'compilers/linux/sources/SHA256SUMS',
        *(f'compilers/{entry["id"]}/package.json' for entry in entries),
        *(f'compilers/{name}' for name in local),
        *(path.relative_to(site).as_posix() for path in archives),
    }
    if allowed & excluded:
        raise ValueError('Pages assets overlap with compiler components')
    if unexpected := paths - allowed - excluded:
        raise ValueError(f'Unclassified site files: {sorted(unexpected)}')
    if missing := (allowed | excluded) - paths:
        raise ValueError(f'Missing site files: {sorted(missing)}')
    commit = run('git', 'rev-parse', 'HEAD', capture_output=True, text=True).stdout.strip()
    output.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        stage = Path(temp)
        pages = stage / 'pages-site'
        for path in sorted(allowed):
            (pages / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(site / path, pages / path)
        (pages / '.nojekyll').touch()
        shutil.copytree(linux / 'sources', stage / 'linux-sources')
        linux_notices.source_page(pages / 'compilers/linux', archives, source_base, commit)
        digest = local['wabt/wabt.js']['sha256']
        offline(
            pages,
            {
                'url': base + digest + '/wabt.js',
                'integrity': 'sha256-' + base64.b64encode(bytes.fromhex(digest)).decode(),
            },
        )
        artifacts = []
        for path, source in sorted(objects.items()):
            dest = stage / 'objects' / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, dest)
            artifacts.append({'path': path, **local[source.relative_to(compilers).as_posix()]})
        info = {
            'schema': 1,
            'commit': commit,
            'artifactBase': base,
            'sourceBase': source_base,
            'artifacts': artifacts,
            'pageBytes': sum((pages / path).stat().st_size for path in regular_files(pages)),
        }
        (stage / 'inventory.json').write_text(json.dumps(info, indent=2) + '\n')
        hashes = release_sdk.inventory(stage)
        (stage / 'SHA256SUMS').write_text(
            ''.join(f'{digest}  {path.as_posix()}\n' for path, digest in hashes.items())
        )
        for path in ('linux-sources', 'objects', 'pages-site', 'inventory.json', 'SHA256SUMS'):
            target = output / path
            if target.is_dir():
                shutil.rmtree(target)
            (stage / path).replace(target)
        print(f'Split site: {info["pageBytes"]:,} Pages bytes, {len(objects)} objects')
