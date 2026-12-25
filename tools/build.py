"""Build static compiler packages and the content-addressed download catalog."""

import argparse
import base64
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path

from common import BUILD, ROOT

PACKAGES = ROOT / 'public/compilers'
BRIDGE_VERSION = 1  # Linux always writes package-c, even with no external units.


def run(*args, cwd=ROOT, **opts):
    return subprocess.run(args, cwd=cwd, check=True, **opts)


def nim_info():
    info = run('nim', 'dump', '--dump.format:json', '--hints:off', 'src/webnim.nim', capture_output=True)
    conf = json.loads(info.stdout)
    if not (Path(conf['prefixdir']) / 'compiler/cgen.nim').exists():
        raise SystemExit('Install the official Nim distribution with compiler sources.')
    return conf['version'], conf['libpath']


def compile_wasm(src, dest, *, lib=None):
    cache = BUILD / dest.parent.name / dest.stem
    dest.parent.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    stub = cache / 'no_spawn.o'
    run('emcc', '-Oz', '-c', ROOT / 'src/no_spawn.c', '-o', stub)
    flags = [
        '-Oz',
        '-sSTACK_SIZE=8388608',
        '-sINITIAL_MEMORY=33554432',
        '-sALLOW_MEMORY_GROWTH=1',
        '-sMAXIMUM_MEMORY=536870912',
        '-sMODULARIZE=1',
        '-sEXPORT_NAME=createTool',
        '-sENVIRONMENT=worker,node',
        '-sINVOKE_RUN=0',
        '-sEXIT_RUNTIME=1',
        '-sEXPORTED_RUNTIME_METHODS=FS,callMain',
    ]
    if lib:
        flags += ['--preload-file', f'"{lib}@/nim/lib"']
    # Old compilers need a one-shot heap to avoid ARC bugs during imports.
    legacy = lib and dest.parent.name != 'devel' and tuple(map(int, dest.parent.name.split('.'))) < (1, 6, 12)
    # Keep all code generators and the compiler callbacks used by
    # std/compilesettings. Emscripten uses 64-bit time_t even on wasm32.
    defines = ['-d:nimcore', '-d:nimUse64BitCTime'] if lib else []
    run(
        'nim',
        'c',
        '--hints:off',
        '-d:release',
        '--opt:none',
        *defines,
        '--gc:none' if legacy else '--mm:arc',
        '--threads:off',
        '--os:linux',
        '--cpu:wasm32',
        '--cc:clang',
        '--clang.exe:emcc',
        '--clang.linkerexe:emcc',
        '--clang.options.linker:',
        '--parallelBuild:4',
        '--passC:-Oz',
        '--passL:' + ' '.join(flags) + f' "{stub}"',
        f'--nimcache:{cache}',
        f'--out:{dest}',
        src,
        cwd=src.parent,
    )


def metadata(folder, files):
    result = {}
    for name in files:
        data = (folder / name).read_bytes()
        result[name] = {'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    return result


def describe(folder, engine, version, files, formats, revision=None):
    entry = {
        'id': folder.name,
        'engine': engine,
        'version': version,
        'formats': formats,
        'files': metadata(folder, files),
    }
    if engine == 'Nim':
        entry.update(linux=True, bridgeVersion=BRIDGE_VERSION, packageC=True)
    if revision:
        entry['revision'] = revision
    (folder / 'package.json').write_text(json.dumps(entry, indent=2) + '\n')


def stdlib_index(folder, lib):
    # Emscripten packs every file in destination order. Verify the actual
    # archive, including gaps between modules, before publishing any offsets.
    paths = sorted(path.relative_to(lib).as_posix() for path in lib.rglob('*') if path.is_file())
    modules = []
    with (folder / 'nim.data').open('rb') as archive:
        for name in paths:
            data = (lib / name).read_bytes()
            start = archive.tell()
            if archive.read(len(data)) != data:
                raise ValueError(f'{folder.name}: nim.data differs from {name} at byte {start}')
            if name.endswith('.nim'):
                modules.append((name, start, archive.tell()))
        if archive.read(1):
            raise ValueError(f'{folder.name}: unexpected trailing bytes in nim.data')
    missing = {'system.nim', 'pure/strutils.nim'} - {name for name, _, _ in modules}
    if missing:
        raise ValueError(f'{folder.name}: missing standard library modules: {sorted(missing)}')
    (folder / 'stdlib.json').write_text(json.dumps(modules, separators=(',', ':')) + '\n')


def nim_compiler(revision=None):
    version, lib = nim_info()
    folder = PACKAGES / ('devel' if revision else version)
    compile_wasm(ROOT / 'src/webnim.nim', folder / 'nim.js', lib=lib)
    stdlib_index(folder, Path(lib))
    license_file = Path(lib).parent / 'copying.txt'
    if license_file.exists():
        shutil.copy(license_file, folder)
    formats = ['c', 'cpp', 'js', 'check', 'macro', 'arc', 'ast', 'typed']
    if tuple(map(int, version.split('.'))) >= (2, 4, 0):
        formats.insert(2, 'nif')
    describe(folder, 'Nim', version, ['nim.js', 'nim.data', 'nim.wasm', 'stdlib.json'], formats, revision)


def offline(site):
    paths = [
        'index.html',
        'manifest.webmanifest',
        'compilers/index.json',
        'compilers/fflate.js',
        'compilers/wabt/wabt.js',
    ]
    for folder in ('assets', 'codemirror', '_astro'):
        paths.extend(
            path.relative_to(site).as_posix() for path in (site / folder).rglob('*') if path.is_file()
        )
    files = {}
    for path in sorted(paths):
        digest = hashlib.sha256((site / path).read_bytes()).digest()
        files[path] = 'sha256-' + base64.b64encode(digest).decode()
    script = f'const files = {json.dumps(files, indent=2)};\n' + (ROOT / 'src/offline.js').read_text()
    revision = hashlib.sha256(script.encode()).hexdigest()
    (site / 'sw.js').write_text(f'const revision = "{revision}";\n' + script)


def site():
    dest = ROOT / 'dist'
    for name in ('compilers', 'codemirror'):
        shutil.copytree(PACKAGES.parent / name, dest / name, dirs_exist_ok=True)
    shutil.copy(ROOT / 'LICENSE', dest)
    (dest / 'assets').mkdir(exist_ok=True)
    for name in ('CNAME', 'manifest.webmanifest', 'assets/logo.svg', 'assets/logo_bw.png'):
        shutil.copy(PACKAGES.parent / name, dest / name)
    offline(dest)


def catalog():
    entries = [json.loads(p.read_bytes()) for p in PACKAGES.glob('*/package.json')]
    if not entries:
        raise SystemExit('No compiler packages found. Build a compiler first.')
    from wasi import build_wabt

    build_wabt(PACKAGES / 'wabt')
    fflate = ROOT / 'node_modules/fflate'
    shutil.copy(fflate / 'esm/browser.js', PACKAGES / 'fflate.js')
    shutil.copy(fflate / 'LICENSE', PACKAGES / 'LICENSE-fflate')
    # All Nim versions reference a single toolchain, built once after CI
    # merges the version-specific artifacts. Nimony remains independent.
    nim = [e for e in entries if e['engine'] == 'Nim']
    if nim:
        for entry in nim:
            if entry.get('bridgeVersion') != BRIDGE_VERSION or entry.get('packageC') is not True:
                entry['packageC'] = False
                print(
                    f'Warning: rebuild {entry["id"]} for Linux package C support (bridge v{BRIDGE_VERSION}).'
                )
        from wasi import build

        folder = PACKAGES / 'wasi'
        shared = metadata(folder, build(folder))
        for item in shared.values():
            item['folder'] = folder.name
        for entry in nim:
            entry['files'].update(shared)
        # Old, locally cached compilers do not understand the ARM64 target.
        linux = [e for e in nim if e.pop('linux', False)]
        if linux:
            from linux import build as build_linux

            folder = PACKAGES / 'linux'
            assets = {}
            for layer, files in build_linux(folder).items():
                for name, info in metadata(folder, files).items():
                    assets[name] = {**info, 'layer': layer}
            for entry in linux:
                entry['linux'] = assets
    entries.sort(
        key=lambda e: (e['engine'] == 'Nim', 'revision' not in e, tuple(map(int, e['version'].split('.')))),
        reverse=True,
    )
    (PACKAGES / 'index.json').write_text(json.dumps(entries, indent=2) + '\n')
    print('Available:', ', '.join(e['id'] for e in entries))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('target', choices=['nim', 'nimony', 'index', 'site'])
    cli.add_argument('--no-index', action='store_true', help='build only the version-specific CI artifact')
    cli.add_argument('--revision', help='full upstream commit for Nim devel or Nimony HEAD')
    args = cli.parse_args()
    if args.revision is not None and (
        args.target in ('index', 'site') or not re.fullmatch('[0-9a-f]{40}', args.revision)
    ):
        cli.error('--revision requires a 40-character commit ID and a compiler target')
    target = args.target
    if target == 'site':
        site()
    elif target == 'nim':
        nim_compiler(args.revision)
    elif target == 'nimony':
        from nimony import build

        build(compile_wasm, describe, revision=args.revision)
    if not args.no_index and target != 'site':
        catalog()
