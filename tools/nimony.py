"""Cross-build the browser Nimony toolchain. No native tools ship to clients."""

import gzip
import os
import shutil
import subprocess
import tarfile
from pathlib import Path

from common import BUILD, ROOT, fetch, pack

SOURCE = BUILD / 'nimony-src'
BIN = SOURCE / 'bin'
PINS = Path(__file__).with_suffix('.sha256')
TOOLS = ['nifler/webparse', 'nimony/nimsem', 'lengc/shoggoth/shoggoth', 'jorogumo/jorogumo']
IMPORTS = 'syncio, strutils, math, algorithm, options, tables, sequtils, sets'


def patch_nifbuilder(builder):
    # NIF line-info treats unescaped spaces in toolchain and package paths as delimiters.
    marker = 'for c in file:\n      if c.needsEscape:'
    fixed = "for c in file:\n      if c == ' ' or c.needsEscape:"
    text = builder.read_text()
    if text.count(marker) + text.count(fixed) != 1:
        raise SystemExit('Recheck NIF line-info escaping in nifbuilder')
    if marker in text:
        builder.write_text(text.replace(marker, fixed))


def prepare_sources(commit, digest):
    url = f'https://codeload.github.com/nim-lang/nimony/tar.gz/{commit}'
    if digest is None:
        archive = BUILD / 'nimony-head.tar.gz'
        subprocess.run(['curl', '-fsSL', '--retry', '3', url, '-o', archive], check=True)
        with tarfile.open(archive) as source:
            if source.pax_headers.get('comment') != commit:
                raise SystemExit('Unexpected Nimony archive revision')
    else:
        archive = BUILD / f'nimony-{commit}.tar.gz'
        fetch(url, archive, digest)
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
    patch_nifbuilder(SOURCE / 'src/lib/nifbuilder.nim')
    # Recent Nimony uses bitops.byteSwap, which Nim 2.4.4 does not provide.
    bif = SOURCE / 'src/lib/bif.nim'
    text = bif.read_text() if bif.exists() else ''
    if 'let be = byteSwap(x)' in text:
        marker = 'func rVarint(r: var BifReader): uint64 ='
        if text.count(marker) != 1:
            raise SystemExit('Recheck byteSwap compatibility in bif')
        fallback = """when not declared(byteSwap):
  from std/endians import swapEndian64
  func byteSwap(v: uint64): uint64 {.inline.} =
    result = 0'u64
    swapEndian64(addr result, addr v)

"""
        bif.write_text(text.replace(marker, fallback + marker))
    # The upstream memory ceiling (2 GiB) is one past high(int) on wasm32.
    backend = SOURCE / 'src/jorogumo/jorogumo.nim'
    limit = 'MaxMemBytes = 2 * 1024 * 1024 * 1024'
    text = backend.read_text()
    if text.count(limit) != 1:
        raise SystemExit('Recheck the wasm32 memory limit in jorogumo')
    backend.write_text(text.replace(limit, 'MaxMemBytes = high(int32)'))


def prepare_bridge():
    # Install browser hooks only after the native stdlib has been built.
    src = SOURCE / 'src'
    shutil.copy(ROOT / 'src/webparse.nim', src / 'nifler')
    shutil.copy(ROOT / 'src/webpaths.nim', src / 'nimony')

    def replace(name, start, replacement, end=None, count=1):
        path = src / f'{name}.nim'
        text = path.read_text()
        if text.count(start) != count or (
            end and (text.count(end) != 1 or text.index(start) >= text.index(end))
        ):
            raise SystemExit(f'Recheck Nimony bridge in {path.name} at {start}')
        if end:
            start = text[text.index(start) : text.index(end)]
        path.write_text(text.replace(start, replacement))

    replace('nimony/semos', 'proc moduleSuffix*(', 'include webpaths\n\nproc moduleSuffix*(')
    replace('nimony/semos', 'result = modnames.moduleSuffix(f, config.paths)', 'result = webModuleSuffix(f)')
    replace('nimony/semos', 'proc resolveFile*(', '', 'type\n  ImportedFilename* = object')
    # Never spawn nifler or nimony. A fresh worker filesystem contains exactly
    # the inputs already prepared for this run, so no rebuild checks are needed.
    replace(
        'nimony/semos',
        'proc ensureParsed(',
        'proc ensureParsed(nimFile: string; config: NifConfig): string =\n'
        '  webInput(nimFile, moduleSuffix(nimFile, config), true)\n\n',
        'proc loadDepsFile*(',
    )
    resolve = 'resolveFile(c.g.config.paths, origin, f1.path'
    replace('nimony/semimport', resolve + ')', resolve + ', info)', count=2)
    replace(
        'nimony/semimport',
        'resolveFile(c.g.config.paths, getFile(info), c.g.config.expandMM(f1.path))',
        'resolveInclude(c.g.config.paths, getFile(info), c.g.config.expandMM(f1.path), info)',
    )
    imported = '  if not c.processedModules.contains(suffix):\n    c.meta.importedFiles.add f2\n'
    replace(
        'nimony/semimport',
        imported,
        '  webImport(f2, suffix, f1, info)\n' + imported,
        '    result = identToSym(c, moduleName, ModuleY)',
    )
    # Both template and module-level plugin pragmas require native tools.
    replace(
        'nimony/sempragmas',
        'dest.addStrLit(path, pathInfo)',
        'webPluginError(pool.strings[path], pathInfo)',
        count=2,
    )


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
    # Use the stdlib's openArray fallback for contains. The inarray plugin needs a native host.
    subprocess.run(
        [
            BIN / 'nimony',
            'w',
            '-d:nimonyPlugin',
            '--stdcache:stdcache',
            '--nimcache:cache',
            '-o:unused.wasm',
            'main.nim',
        ],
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
    # NIF strings keep spaces verbatim, but line-info encodes them as \20.
    prefixes = {prefix, prefix.replace(b' ', rb'\20')}
    cache = SOURCE / 'stdcache'
    for path in sorted(cache.rglob('*.nif')):
        if path.name.endswith(('.s.nif', '.s.idx.nif', '.x.nif')):
            data = path.read_bytes()
            for original in prefixes:
                data = data.replace(original, b'/nimony'.ljust(len(original), b'/'))
            files['/std/' + path.name] = data
    for path in sorted((SOURCE / 'lib').rglob('*.nim')):
        files['/nimony/' + path.relative_to(SOURCE).as_posix()] = path.read_bytes()
    dest.write_bytes(gzip.compress(pack(files), mtime=0))
    return version


def build(compile_wasm, describe, revision=None):
    BUILD.mkdir(exist_ok=True)
    if revision:
        build_package(compile_wasm, describe, revision)
    else:
        for line in PINS.read_text().splitlines():
            digest, commit, version = line.split()
            build_package(compile_wasm, describe, commit, digest, version)


def build_package(compile_wasm, describe, commit, digest=None, expected=None):
    prepare_sources(commit, digest)
    library = BUILD / 'stdlib.gz'
    version = prepare_library(library)
    if expected and version != expected:
        raise SystemExit(f'Nimony {commit} reports {version}, expected {expected}')
    revision = None if expected else commit
    prepare_bridge()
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
