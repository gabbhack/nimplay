"""Cross-build a single-file Nimony toolchain. No native tools ship to clients."""

import os
import shutil
import subprocess
import tarfile
from pathlib import Path

from common import BUILD, ROOT, fetch, pack

SOURCE = BUILD / 'nimony-src'
BIN = SOURCE / 'bin'
COMMIT = 'e5cbbd7794d574cfa4be22057ba1f9c851d80b74'
TOOLS = ['nifler/webparse', 'nimony/nimsem', 'lengc/shoggoth/shoggoth', 'jorogumo/jorogumo']
IMPORTS = 'syncio, strutils, math, algorithm, options, tables, sequtils, sets'


def prepare_sources(revision):
    commit = revision or COMMIT
    url = f'https://codeload.github.com/nim-lang/nimony/tar.gz/{commit}'
    if revision:
        archive = BUILD / 'nimony-head.tar.gz'
        subprocess.run(['curl', '-fsSL', '--retry', '3', url, '-o', archive], check=True)
        with tarfile.open(archive) as source:
            if source.pax_headers.get('comment') != revision:
                raise SystemExit('Unexpected Nimony archive revision')
    else:
        archive = BUILD / f'nimony-{COMMIT}.tar.gz'
        fetch(url, archive, '09aae515e36fd0a8afbc0e3c3cb9f263fee097a140dc59828692c7f954acb781')
    shutil.rmtree(SOURCE, ignore_errors=True)
    BIN.mkdir(parents=True)
    subprocess.run(['tar', 'xzf', archive, '--strip-components=1', '-C', SOURCE], check=True)
    parser = SOURCE / 'src/nifler/nimparser'
    pin = (parser / 'upstream.commit').read_text().split()[0]
    fetch(
        f'https://raw.githubusercontent.com/nim-lang/Nim/{pin}/compiler/parser.nim',
        parser / 'parser.nim',
        'aa8284f2cf16d806102f17c727038e5b194e98b03650eca12b5607b15f78bf53',
    )
    shutil.copy(ROOT / 'src/webparse.nim', SOURCE / 'src/nifler')
    # The upstream memory ceiling (2 GiB) is one past high(int) on wasm32.
    backend = SOURCE / 'src/jorogumo/jorogumo.nim'
    limit = 'MaxMemBytes = 2 * 1024 * 1024 * 1024'
    text = backend.read_text()
    if text.count(limit) != 1:
        raise SystemExit('Recheck the wasm32 memory limit in jorogumo')
    backend.write_text(text.replace(limit, 'MaxMemBytes = high(int32)'))


def prepare_library(dest):
    # Only the standard modules are compiled at build time. The native driver
    # computes the dependency graph and prepares both checked and lowered NIF.
    for tool in ['nifmake/nifmake', 'nimony/nimony', 'nifler/nifler', *TOOLS[1:]]:
        name = Path(tool).name
        subprocess.run(
            [
                'nim',
                'c',
                '--hints:off',
                '-d:release',
                '--opt:none',
                '--parallelBuild:4',
                f'--nimcache:{BUILD}/native/{name}',
                f'--out:{BIN / name}',
                f'src/{tool}.nim',
            ],
            cwd=SOURCE,
            check=True,
        )
    env = dict(os.environ, PATH=str(BIN) + os.pathsep + os.environ['PATH'])
    (SOURCE / 'main.nim').write_text(f'import std/[{IMPORTS}]\necho 0\n')
    subprocess.run(
        [BIN / 'nimony', 'w', '--stdcache:stdcache', '--nimcache:cache', '-o:unused.wasm', 'main.nim'],
        cwd=SOURCE,
        env=env,
        check=True,
    )
    version = subprocess.check_output(
        [BIN / 'nimony', '--version'], stderr=subprocess.STDOUT, text=True
    ).split()[0]
    files = {}
    # .s.nif indexes contain byte offsets. Relocate the absolute toolchain
    # prefix without moving any subsequent bytes; MEMFS normalizes repeated /.
    prefix = bytes(SOURCE)
    virtual = b'/nimony'.ljust(len(prefix), b'/')
    cache = SOURCE / 'stdcache'
    for path in sorted(cache.rglob('*.nif')):
        if path.name.endswith(('.s.nif', '.s.idx.nif', '.x.nif')):
            files['/std/' + path.name] = path.read_bytes().replace(prefix, virtual)
    for path in sorted((SOURCE / 'lib').rglob('*.nim')):
        files['/nimony/' + path.relative_to(SOURCE).as_posix()] = path.read_bytes()
    pack(files, dest)
    return version


def build(compile_wasm, describe, revision=None):
    BUILD.mkdir(exist_ok=True)
    prepare_sources(revision)
    library = BUILD / 'stdlib.gz'
    version = prepare_library(library)
    folder = ROOT / 'public/compilers' / ('nimony-head' if revision else f'nimony-{version}')
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(library, folder / library.name)
    shutil.copy(SOURCE / 'license.txt', folder)
    files = [library.name]
    for tool in [*TOOLS, 'lengc/lengc']:
        name = Path(tool).name
        compile_wasm(SOURCE / 'src' / (tool + '.nim'), folder / (name + '.js'))
        files.extend([name + '.js', name + '.wasm'])
    describe(folder, 'Nimony', version, files, ['c', 'cpp', 'llvm', 'nif', 'js', 'check'], revision=revision)
