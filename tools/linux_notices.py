"""Prepare Linux notices and the matching GitHub Release downloads."""

import gzip
import hashlib
import json
import os
import re
import shutil
import tarfile
from concurrent.futures import ThreadPoolExecutor
from xml.etree import ElementTree

from common import BUILD, ROOT, fetch

CACHE = BUILD / 'linux/sources'
PINS = ROOT / 'tools/linux-sources.sha256'
DIST = 'https://distfiles.alpinelinux.org/distfiles/v3.24/'
# Full upstream trees, including unkernel's patches and build scripts and
# Alpine's APKBUILD files, patches and configs for BusyBox, TinyCC and ALSA.
ARCHIVES = {
    'unkernel': (
        'pithings/unkernel',
        '8c60aa603a3e57e385b2abc7217702faf9a6cf81',
        '007b34370ac4c6376f071da8b91fd16b6307edaed3bf1ee2a5078e5fb0653d24',
    ),
    'wland': (
        'pithings/wland',
        'e72f4c9c7577b7549a80096d028f5d255aa86df0',
        '51531a7745f64918f5e17b2c31d6421469e2135876277a9c1f34667b803570a8',
    ),
    'aports': (
        'alpinelinux/aports',
        '440576dfec0247bbf8648a7403ee55780f5d821d',
        '59dec11b28a8278ed15c810f1b600d05a2695cd72dcb2c77aa31eb1bdb742d5c',
    ),
}
KERNEL = 'linux-7.3.8.tar.xz'
KERNEL_SHA = '92e118f37ec9971bb20f91144cc5907fac4af7899f60109681ce2462e0e22eec'
# unkernel embeds a static BusyBox built from an older Alpine recipe.
BUSYBOX = 'busybox@1.37.0-r32'
BUSYBOX_REV = '45a0d26f95d0df04a333893536665219275ad52f'
BUSYBOX_RECIPE = f'aports-{BUSYBOX_REV}-main-busybox.tar.gz'
BASE = {BUSYBOX, 'utmps@0.1.3.3-r0', 'skalibs@2.15.0.0-r0'}
HOSTED = {'musl', 'alsa-lib', 'tcc'} | {key.split('@')[0] for key in BASE}


def alpine_sources(packages):
    sources = {}
    for line in PINS.read_text().splitlines():
        digest, key, filename, *notices = line.split()
        if not notices or key in sources:
            raise ValueError(f'Invalid Linux notice entry for {key}')
        sources[key] = digest, filename, notices
    expected = set(packages) | BASE
    if expected != sources.keys():
        raise ValueError(f'Update Linux sources and notices for {sorted(expected ^ sources.keys())}')
    return sources


def members(archive, paths):
    # Match exact, root-relative paths (e.g. alsa-lib has a different
    # license in aserver/COPYING). Never unpack arbitrary paths on the site.
    with tarfile.open(archive, 'r|*') as tar:
        for member in tar:
            path = member.name.partition('/')[2]
            if member.isfile() and path in paths:
                data = tar.extractfile(member).read()
                try:
                    text = data.decode()
                except UnicodeDecodeError:
                    text = data.decode('latin-1')
                yield path, text


def source_archive(source):
    digest, filename, _ = source
    CACHE.mkdir(parents=True, exist_ok=True)
    archive = CACHE / filename
    # SDL_image is in testing, not in the stable distfiles mirror.
    url = (
        'https://codeload.github.com/libsdl-org/SDL_image/tar.gz/refs/tags/release-3.4.4'
        if filename == 'sdl3_image-3.4.4.tar.gz'
        else DIST + filename
    )
    fetch(url, archive, digest)
    return archive


def alpine_notice(source):
    _, filename, paths = source
    archive = source_archive(source)
    files = dict(members(archive, paths))
    for path in paths:
        # libdrm has no top-level COPYING. Keep the actual licence blocks in
        # its files, and the per-file attributions for GBM, ALSA, TinyCC, etc.
        text = files.get(path, '')
        if path.endswith(('.c', '.h')):
            comments = re.findall(r'/\*.*?\*/', text, re.S)
            text = '\n'.join(c for c in comments if 'copyright' in c.lower())
        if not text.strip():
            raise ValueError(f'Missing upstream notice: {filename} / {path}')
        files[path] = text
    text = '\n'.join(files[path] for path in paths)
    if 'copyright' not in text.lower() or len(text.strip()) < 200:
        raise ValueError(f'Missing upstream notice for {filename}')
    return text


def check_recipes(sources, snapshot):
    # Match the actual distfile, not just a plausible name or package version.
    # Read APKBUILD as data; never source the shell scripts on the host.
    paths = {
        f'{repo}/{key.split("@")[0]}/APKBUILD': key
        for key in sources
        for repo in ('main', 'community', 'testing')
    }
    recipes = {paths[path]: text for path, text in members(snapshot, paths)}
    for key, (_, filename, _) in sources.items():
        _, version = key.split('@')
        ver, rel = version.rsplit('-r', 1)
        recipe = recipes.get(key, '').splitlines()
        checksum = hashlib.sha512((CACHE / filename).read_bytes()).hexdigest()
        if (
            f'pkgver={ver}' not in recipe
            or f'pkgrel={rel}' not in recipe
            or f'{checksum}  {filename}' not in recipe
        ):
            raise ValueError(f'No matching Alpine recipe for {key} / {filename}')


def busybox_recipe(output):
    # Alpine GitLab rejects CI downloads of subdirectories. Keep only the pinned recipe from the mirror.
    src = CACHE / f'aports-{BUSYBOX_REV}.tar.gz'
    fetch(
        f'https://codeload.github.com/alpinelinux/aports/tar.gz/{BUSYBOX_REV}',
        src,
        'f595cda6771cc0993f710d1cb07ae7adb68380c8c0174f83aae1020184837638',
    )
    with (
        tarfile.open(src, 'r|gz') as archive,
        gzip.GzipFile(output / BUSYBOX_RECIPE, 'wb', mtime=0) as compressed,
        tarfile.open(fileobj=compressed, mode='w|') as recipe,
    ):
        for member in archive:
            if member.isfile() and member.name.startswith(f'aports-{BUSYBOX_REV}/main/busybox/'):
                recipe.addfile(member, archive.extractfile(member))


def corresponding_source(output):
    for name, (repo, commit, digest) in ARCHIVES.items():
        if name != 'aports':
            version = json.loads((ROOT / 'node_modules' / name / 'package.json').read_text())['version']
            if not version.endswith('-' + commit[:7]):
                raise ValueError(f'Update {name} corresponding source for {version}')
        src = CACHE / f'{name}-{commit}.tar.gz'
        fetch(f'https://codeload.github.com/{repo}/tar.gz/{commit}', src, digest)
        shutil.copyfile(src, output / src.name)
    busybox_recipe(output)
    fetch('https://cdn.kernel.org/pub/linux/kernel/v7.x/' + KERNEL, CACHE / KERNEL, KERNEL_SHA)
    shutil.copyfile(CACHE / KERNEL, output / KERNEL)


def source_tag(folder):
    return 'linux-sources-' + hashlib.sha256((folder / 'SHA256SUMS').read_bytes()).hexdigest()


def checksums(files):
    return {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in files}


def manifest(digests):
    return ''.join(f'{digest}  {name}\n' for name, digest in digests.items()).encode()


def protocol_notices():
    # wland's LICENSE explicitly excludes the upstream Wayland protocols.
    with tarfile.open(CACHE / f'wland-{ARCHIVES["wland"][1]}.tar.gz') as tar:
        for member in tar:
            if member.isfile() and '/protocol/' in member.name and member.name.endswith('.xml'):
                root = ElementTree.parse(tar.extractfile(member))
                yield from (node.text for node in root.findall('copyright'))


def publish(folder, packages):
    sources = alpine_sources(packages)
    CACHE.mkdir(parents=True, exist_ok=True)
    output = folder / 'sources'
    if output.exists():
        shutil.rmtree(output)  # Do not advertise obsolete versions.
    output.mkdir()
    with (
        ThreadPoolExecutor(5) as pool,
        (folder / 'THIRD-PARTY-NOTICES.txt').open('w', encoding='utf-8') as out,
    ):
        notices = pool.map(alpine_notice, sources.values())
        corresponding_source(output)
        for key, text in zip(sources, notices, strict=True):
            print(f'\n=== {key} ===', *packages.get(key, ['(BusyBox static)']), text, sep='\n', file=out)
            if key.split('@')[0] in HOSTED:
                src = CACHE / sources[key][1]
                shutil.copyfile(src, output / src.name)
        for name in [
            'libglvnd-LICENSE',
            'unkernel-LICENSE',
            'unkernel-LICENSE-MIT',
            'unkernel-THIRD-PARTY.md',
            'wland-LICENSE',
        ]:
            print(f'\n=== {name} ===', (folder / name).read_text(), sep='\n', file=out)
        print('\n=== wland protocols ===', *protocol_notices(), sep='\n', file=out)
    check_recipes({BUSYBOX: sources.pop(BUSYBOX)}, output / BUSYBOX_RECIPE)
    check_recipes(sources, output / f'aports-{ARCHIVES["aports"][1]}.tar.gz')
    shutil.copy(PINS, folder)
    files = sorted(output.iterdir())
    (output / 'SHA256SUMS').write_bytes(manifest(checksums(files)))
    repo = os.environ.get('GITHUB_REPOSITORY', 'gabbhack/nimplay')
    url = f'https://github.com/{repo}/releases/download/{source_tag(output)}'
    links = '\n'.join(f'<li><a href="{url}/{p.name}" download>{p.name}</a></li>' for p in files)
    page = (ROOT / 'tools/linux-sources.html').read_text()
    (folder / 'index.html').write_text(
        page.replace('<!-- files -->', links).replace('SOURCE_URL', url).replace('KERNEL_SHA256', KERNEL_SHA)
    )
