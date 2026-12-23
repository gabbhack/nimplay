"""Build static compiler packages and the content-addressed download catalog."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'build'
PACKAGES = ROOT / 'public/compilers'


def run(*args, cwd=ROOT, **opts):
    return subprocess.run(args, cwd=cwd, check=True, **opts)


def nim_info():
    info = run('nim', 'dump', '--dump.format:json', '--hints:off',
               'src/nimscript.nim', capture_output=True)
    conf = json.loads(info.stdout)
    if not (Path(conf['prefixdir']) / 'compiler/nimeval.nim').exists():
        raise SystemExit('Install the official Nim distribution with compiler sources.')
    return conf['version'], conf['libpath']


def compile_wasm(src, dest, *, vm=False, lib=None):
    cache = BUILD / dest.parent.name / dest.stem
    dest.parent.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    stub = cache / 'no_spawn.o'
    run('emcc', '-Oz', '-c', ROOT / 'src/no_spawn.c', '-o', stub)
    flags = ['-Oz', '-sSTACK_SIZE=8388608', '-sINITIAL_MEMORY=33554432',
             '-sALLOW_MEMORY_GROWTH=1', '-sMAXIMUM_MEMORY=536870912',
             '-sMODULARIZE=1', '-sEXPORT_NAME=createTool', '-sENVIRONMENT=worker,node']
    if vm:
        flags += ['-sEXPORTED_FUNCTIONS=_main,_runScript', '-sEXPORTED_RUNTIME_METHODS=ccall,FS',
                  '--preload-file', f'"{lib}@/nim/lib"']
    else:
        flags += ['-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sEXPORTED_RUNTIME_METHODS=FS,callMain']
    # ARC lowers peak memory during imports. With Nim 1.6.0–1.6.10 it
    # breaks std/json or silently drops VM output; keep their one-shot heaps.
    legacy = vm and tuple(map(int, dest.parent.name.split('.'))) < (1, 6, 12)
    # vmops.registerAdditionalOps only installs compiler callbacks (including
    # std/compilesettings) when the embedded compiler is built with nimcore.
    # Its osproc dependency must match Emscripten's 64-bit time_t on wasm32.
    defines = ['-d:nimcore', '-d:nimUse64BitCTime'] if vm else []
    run('nim', 'c', '--hints:off', '-d:release', '--opt:none', *defines,
        '--gc:none' if legacy else '--mm:arc', '--threads:off', '--os:linux',
        '--cpu:wasm32', '--cc:clang', '--clang.exe:emcc', '--clang.linkerexe:emcc',
        '--clang.options.linker:', '--parallelBuild:4', '--passC:-Oz',
        '--passL:' + ' '.join(flags) + f' "{stub}"', f'--nimcache:{cache}',
        f'--out:{dest}', src, cwd=src.parent)


def describe(folder, engine, version, files, formats):
    entry = {'id': folder.name, 'engine': engine, 'version': version, 'formats': formats, 'files': {}}
    for name in files:
        data = (folder / name).read_bytes()
        entry['files'][name] = {'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    (folder / 'package.json').write_text(json.dumps(entry, indent=2) + '\n')


def nim_vm():
    version, lib = nim_info()
    folder = PACKAGES / version
    compile_wasm(ROOT / 'src/nimscript.nim', folder / 'nim.js', vm=True, lib=lib)
    license_file = Path(lib).parent / 'copying.txt'
    if license_file.exists():
        shutil.copy(license_file, folder)
    formats = ['c', 'cpp', 'js']
    if tuple(map(int, version.split('.'))) >= (2, 4, 0):
        formats.insert(2, 'nif')
    describe(folder, 'Nim', version, ['nim.js', 'nim.data', 'nim.wasm'], formats)


def catalog():
    entries = [json.loads(p.read_bytes()) for p in PACKAGES.glob('*/package.json')]
    if not entries:
        raise SystemExit('No compiler packages found. Build a compiler first.')
    entries.sort(key=lambda e: (e['engine'] == 'Nim', tuple(map(int, e['version'].split('.')))),
                 reverse=True)
    (PACKAGES / 'index.json').write_text(json.dumps(entries, indent=2) + '\n')
    print('Available:', ', '.join(e['id'] for e in entries))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('target', choices=['nim', 'nimony', 'index'])
    target = cli.parse_args().target
    if target == 'nim':
        nim_vm()
    elif target == 'nimony':
        from nimony import build
        build(compile_wasm, describe)
    catalog()
