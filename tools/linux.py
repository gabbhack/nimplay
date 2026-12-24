"""Build the optional Linux ARM64 runtime. No target executables run on the host."""

import gzip
import io
import re
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import linux_notices
from common import BUILD, ROOT, fetch

MODULES = ROOT / 'node_modules'
PINS = ROOT / 'tools/linux.sha256'
CACHE = BUILD / 'linux'


def bundle(entry, name):
    # All executable bytes come from the verified package, including wland's
    # WASM. Do not bundle the optional Vulkan or remote-client entry points.
    return subprocess.check_output(
        [
            MODULES / '.bin/esbuild',
            entry,
            '--bundle',
            '--minify',
            '--log-level=warning',
            '--global-name=' + name,
            '--define:import.meta.url=self.location.href',
            '--external:./_chunks/vk-*.mjs',
            '--external:./client.mjs',
        ],
        cwd=ROOT,
    )


def kernels(folder):
    # Split the upstream SMP custom section off the single-CPU kernel. Keep
    # names and producers: unkernel checks the exact base hash before patching.
    src = io.BytesIO((MODULES / 'unkernel/dist/unkernel.wasm').read_bytes())

    def leb128():
        n = shift = 0
        while True:
            byte = src.read(1)[0]
            n |= (byte & 127) << shift
            if byte < 128:
                return n
            shift += 7

    base = bytearray(src.read(8))
    patch = None
    while section := src.read(1):
        start = src.tell() - 1
        size = leb128()
        end = src.tell() + size
        name = src.read(leb128()) if section == b'\0' else None
        data = src.getbuffer()[start:end]
        if name == b'unkernel.kernel.smp.kwpatch':
            patch = data
        elif name != b'unkernel.datadisk':
            base.extend(data)
        src.seek(end)
    if not patch:
        raise ValueError('Missing unkernel SMP section')
    for name, data in [('kernel', base), ('smp', patch)]:
        (folder / f'{name}.gz').write_bytes(gzip.compress(data, mtime=0))


def download(line):
    digest, group, url = line.split()
    archive = CACHE / Path(url).name
    fetch(url, archive, digest)
    return group, archive


def sdl3(work, packages):
    # Use SDL3's built-in software/X11 backend. Cross-compile its two small
    # companion libraries against the pinned guest ABI, without pulling in
    # HarfBuzz, GLib or external image codecs. Do not execute target binaries.
    packages['sdl3_ttf@3.2.2-r0'] = ['libSDL3_ttf.so.0 (built from source)']
    packages['sdl3_image@3.4.4-r1'] = ['libSDL3_image.so.0 (built from source)']
    src = work / 'sdl'
    for key, source in linux_notices.alpine_sources(packages).items():
        if not key.startswith('sdl3'):
            continue
        dest = src / key.split('@')[0]
        dest.mkdir(parents=True)
        archive = linux_notices.source_archive(source)
        subprocess.run(
            ['bsdtar', '--no-same-owner', '--strip-components', '1', '-xf', archive, '-C', dest], check=True
        )

    sdk = work / 'linux'
    display = work / 'display/usr'
    lib = display / 'lib'
    for name in ('ttf', 'image'):
        folder = src / ('sdl3_' + name)
        soname = f'libSDL3_{name}.so.0'
        files = sorted(path for path in (folder / 'src').glob('*.c') if path.name != 'IMG_xxx.c')
        extra = (
            [lib / 'libfreetype.so.6']
            if name == 'ttf'
            else ['-DUSE_STBIMAGE', '-DLOAD_PNG', '-DLOAD_JPG', '-DLOAD_BMP', '-DSAVE_PNG=0', '-DSAVE_JPG=0']
        )
        subprocess.run(
            [
                'clang',
                '--target=aarch64-linux-musl',
                '--sysroot=' + str(sdk),
                '-fuse-ld=lld',
                '-nostdlib',
                '-shared',
                '-fPIC',
                '-Oz',
                '-fvisibility=hidden',
                '-s',
                f'-Wl,-soname,{soname},-z,defs',
                '-o',
                lib / soname,
                '-I',
                src / 'sdl3/include',
                '-I',
                folder / 'include',
                '-I',
                display / 'include/freetype2',
                *files,
                *extra,
                lib / 'libSDL3.so.0',
                sdk / 'lib/libc.musl-aarch64.so.1',
            ],
            check=True,
        )


def display(root):
    # Xwayland -shm needs GL loader libraries, but no GPU drivers. Keep
    # just the ELF dependencies and the X11 libraries SDL opens at runtime.
    lib = root / 'usr/lib'
    pending = [
        'libSDL2-2.0.so.0',
        'libSDL3_ttf.so.0',
        'libSDL3_image.so.0',
        'libX11.so.6',
        'libXext.so.6',
        'libXcursor.so.1',
        'libXi.so.6',
        'libXrandr.so.2',
        'libXfixes.so.3',
        'libXss.so.1',
        'libXrender.so.1',
        'libX11-xcb.so.1',
    ]
    keep = set()

    def dependencies(path):
        dynamic = subprocess.check_output(['readelf', '-d', path], text=True, env={'LC_ALL': 'C'})
        pending.extend(re.findall(r'\(NEEDED\).*?\[(.*?)\]', dynamic))

    for binary in ('Xwayland', 'xkbcomp'):
        dependencies(root / 'usr/bin' / binary)
    while pending:
        name = pending.pop()
        if name in keep or name.startswith('libc.musl') or name == 'libc.so':
            continue
        path = lib / name
        dependencies(path)
        if path.is_symlink():
            target = path.resolve(strict=True)
            path.unlink()
            shutil.copy(target, path)
        keep.add(name)
    for path in lib.iterdir():
        if path.name not in keep:
            if path.is_dir():
                shutil.rmtree(path)
            else:
                path.unlink()
    for path in (root / 'usr/share/X11/locale').iterdir():
        if path.is_dir() and path.name not in ('C', 'iso8859-1', 'en_US.UTF-8'):
            shutil.rmtree(path)
    relay = root / 'usr/bin/wlandr'
    relay.write_bytes(
        subprocess.check_output(
            [
                'node',
                '-e',
                'process.stdout.write(require("node:zlib").brotliDecompressSync('
                'require("node:fs").readFileSync(process.argv[1])))',
                MODULES / 'wland/dist/wlandr-linux-arm64.br',
            ]
        )
    )
    relay.chmod(0o755)
    return ['usr/bin/wlandr', 'usr/bin/Xwayland', 'usr/bin/xkbcomp', 'usr/lib', 'usr/share/X11']


def layer(group, root, folder):
    if group == 'linux':
        # Dynamic musl, including its stddef.h instead of TinyCC's.
        for path in [
            'libc.a',
            'tcc/include/stddef.h',
            'tcc/bcheck.o',
            'tcc/bt-exe.o',
            'tcc/bt-log.o',
            'tcc/runmain.o',
        ]:
            (root / 'usr/lib' / path).unlink(missing_ok=True)
        files = ['lib', 'usr/lib', 'usr/include', 'usr/bin/tcc']
    elif group == 'audio':
        files = [
            'usr/share/alsa',
            *sorted(p.relative_to(root) for p in (root / 'usr/lib').glob('libasound.so.*')),
        ]
    else:
        files = display(root)
    tar = subprocess.check_output(
        ['tar', '--format=gnu', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '-cf', '-', *files],
        cwd=root,
    )
    (folder / f'{group}.tar.gz').write_bytes(gzip.compress(tar, mtime=0))


def build(folder):
    CACHE.mkdir(parents=True, exist_ok=True)
    folder.mkdir(exist_ok=True)
    packages = {}
    kernels(folder)
    for name, source in [('linux', 'src/linux.js'), ('display', 'src/display.js')]:
        (folder / f'{name}.js.gz').write_bytes(gzip.compress(bundle(source, 'nim' + name.title()), mtime=0))
    (folder / 'wland.gz').write_bytes(
        gzip.compress((MODULES / 'wland/dist/wland.wasm').read_bytes(), mtime=0)
    )
    with tempfile.TemporaryDirectory() as work, ThreadPoolExecutor(6) as pool:
        for group, archive in pool.map(download, PINS.read_text().splitlines()):
            root = Path(work) / group
            root.mkdir(exist_ok=True)
            metadata = root / '.PKGINFO'
            metadata.unlink(missing_ok=True)
            subprocess.run(['bsdtar', '--no-same-owner', '-xf', archive, '-C', root], check=True)
            if archive.suffix == '.xbps':
                if not archive.name.startswith('libglvnd-'):
                    raise ValueError(f'Missing Void notice for {archive.name}')
                # libglvnd comes from Void, not Alpine. Keep the actual
                # attribution, not .PKGINFO left by the preceding archive.
                shutil.copy(root / 'props.plist', folder / (archive.name + '.plist'))
                shutil.copy(root / 'usr/share/licenses/libglvnd/LICENSE', folder / 'libglvnd-LICENSE')
            else:
                info = dict(re.findall(r'^(origin|pkgver) = (.+)$', metadata.read_text(), re.M))
                key = info['origin'] + '@' + info['pkgver']
                packages.setdefault(key, []).append(archive.name)
                shutil.copy(metadata, folder / (archive.name + '.txt'))
        sdl3(Path(work), packages)
        for group in ('linux', 'audio', 'display'):
            layer(group, Path(work) / group, folder)
    for mod, names in [('unkernel', ['LICENSE', 'LICENSE-MIT', 'THIRD-PARTY.md']), ('wland', ['LICENSE'])]:
        for name in names:
            shutil.copy(MODULES / mod / name, folder / f'{mod}-{name}')
    shutil.copy(PINS, folder)
    linux_notices.publish(folder, packages)
    return {
        'core': ['linux.js.gz', 'kernel.gz', 'linux.tar.gz'],
        'display': ['display.js.gz', 'display.tar.gz', 'wland.gz'],
        'audio': ['audio.tar.gz'],
        'smp': ['smp.gz'],
    }
