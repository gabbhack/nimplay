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
        flags += ['-sEXPORTED_FUNCTIONS=_main,_runScript', '-sEXPORTED_RUNTIME_METHODS=ccall',
                  '--preload-file', f'"{lib}@/nim/lib"']
    else:
        flags += ['-sINVOKE_RUN=0', '-sEXIT_RUNTIME=1', '-sEXPORTED_RUNTIME_METHODS=FS,callMain']
    # Without GC the VM heap dies with the worker. Nim's allocator hits the
    # 512 MiB limit importing strutils in 2.2.2 and 2.2.4. Use Emscripten's
    # libc interface only there: the 2.4 VM requires 16-byte alignment.
    allocator = ['-d:useMalloc'] if vm and dest.parent.name in ('2.2.2', '2.2.4') else []
    # Legacy Nim VMs use the i386 profile. Nimony must use wasm32's ABI: the
    # i386 alignment of 64-bit values breaks nimsem on generic instantiations.
    cpu = 'i386' if vm else 'wasm32'
    run('nim', 'c', '--hints:off', '-d:release', '--opt:none', *allocator,
        '--gc:none' if vm else '--mm:arc', '--threads:off', '--os:linux',
        f'--cpu:{cpu}', '--cc:clang', '--clang.exe:emcc', '--clang.linkerexe:emcc',
        '--clang.options.linker:', '--parallelBuild:4', '--passC:-Oz',
        '--passL:' + ' '.join(flags) + f' "{stub}"', f'--nimcache:{cache}',
        f'--out:{dest}', src, cwd=src.parent)


def describe(folder, engine, version, files):
    entry = {'id': folder.name, 'engine': engine, 'version': version, 'files': {}}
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
    describe(folder, 'Nim', version, ['nim.js', 'nim.data', 'nim.wasm'])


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
