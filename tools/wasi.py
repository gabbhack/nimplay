"""Package the shared wasm32-wasi C toolchain. npm ci pins the binary assets."""

import shutil
import subprocess
import tarfile

from common import BUILD, ROOT, fetch, pack

MODULES = ROOT / 'node_modules'
CLANG = MODULES / '@live-codes/clang-wasm'
SHIM = MODULES / '@bjorn3/browser_wasi_shim'
# wasi-sdk 33, matching @live-codes/clang-wasm/THIRD-PARTY-NOTICES.md.
LIBC = '161b3195fc2558d2b1ba3eb9ffae3b2b47407623'
NOTICES = {
    'THIRD-PARTY-NOTICES.md': CLANG / 'THIRD-PARTY-NOTICES.md',
    'LICENSE.llvm.txt': MODULES / '@wasm-idle/llvm-core/LICENSE.llvm.txt',
    'LICENSE-clang-wasm': CLANG / 'LICENSE',
    'LICENSE-browser-wasi-shim': SHIM / 'LICENSE-MIT',
}
LIBC_NOTICES = (
    'LICENSE',
    'LICENSE-MIT',
    'LICENSE-APACHE',
    'LICENSE-APACHE-LLVM',
    'fts/musl-fts/COPYING',
    'libc-bottom-half/cloudlibc/LICENSE',
    'libc-top-half/musl/COPYRIGHT',
)
FILES = ('wasi.js', 'wasi_main.c', 'clang.wasm.gz', 'lld.wasm.gz', 'sysroot.gz')


def licenses(folder):
    for name, source in NOTICES.items():
        shutil.copy(source, folder / name)
    archive = BUILD / 'wasi-libc.tar.gz'
    fetch(
        f'https://codeload.github.com/WebAssembly/wasi-libc/tar.gz/{LIBC}',
        archive,
        '3bc20d349e6f9fbc4602fb29c80706a25b2875569c3320b11f7f4cf291903f9c',
    )
    with tarfile.open(archive) as src:
        for name in LIBC_NOTICES:
            dest = folder / 'wasi-libc' / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(src.extractfile(f'wasi-libc-{LIBC}/{name}').read())


def build_wabt(folder):
    folder.mkdir(exist_ok=True)
    shutil.copy(MODULES / 'wabt/index.js', folder / 'wabt.js')
    shutil.copy(MODULES / 'wabt/LICENSE', folder / 'LICENSE-wabt')


def build(folder):
    if not CLANG.exists():
        raise SystemExit('Run npm ci before building the Nim catalog.')
    BUILD.mkdir(exist_ok=True)
    folder.mkdir(exist_ok=True)
    licenses(folder)
    subprocess.run(
        [
            MODULES / '.bin/esbuild',
            'src/wasi.js',
            '--bundle',
            '--preserve-symlinks',
            '--log-level=warning',
            '--global-name=nimWasi',
            f'--outfile={folder}/wasi.js',
        ],
        cwd=ROOT,
        check=True,
    )
    shutil.copy(ROOT / 'src/wasi_main.c', folder)
    assets = CLANG / 'assets/bin'
    for name in ['clang.wasm.gz', 'lld.wasm.gz']:
        shutil.copy(assets / name, folder)
    # Only C headers, startup objects, libc and compiler-rt. No C++ or SDK JS.
    with tarfile.open(assets / 'sysroot.tar.gz') as src:
        files = {
            f.name: src.extractfile(f).read()
            for f in src
            if f.isfile()
            and (
                f.name.startswith(('include/wasm32-wasi/', 'lib/clang/22/'))
                or f.name in ('lib/wasm32-wasi/crt1.o', 'lib/wasm32-wasi/libc.a', 'lib/wasm32-wasi/libm.a')
            )
        }
    files['include/wasm32-wasi/sys/syscall.h'] = (ROOT / 'src/wasi_syscall.h').read_bytes()
    # This step runs outside the compiler image. Use the locked JS compressor
    # so the host's Python and zlib versions cannot change the SDK digest.
    compressed = subprocess.check_output(
        [
            'node',
            '-e',
            """const input = require('node:fs').readFileSync(0);
               process.stdout.write(require('fflate').gzipSync(input, { level: 9, mtime: 0 }))""",
        ],
        cwd=ROOT,
        input=pack(files),
    )
    (folder / 'sysroot.gz').write_bytes(compressed)
    return FILES
