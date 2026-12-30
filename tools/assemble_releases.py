"""Rehearse a split deployment from reviewed, locally cached signed releases."""

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import tarfile
import tempfile
from html.parser import HTMLParser
from pathlib import Path

import build_sdk
import release_sdk
import static_site
from release_sdk import check


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as data:
        while chunk := data.read(1024 * 1024):
            sha.update(chunk)
    return sha.hexdigest()


def extract(archives, pin, dest):
    check(re.fullmatch('[a-f0-9]{64}', pin), 'Invalid archive pin')
    source = archives / f'{pin}.tar'
    check(
        not source.is_symlink() and source.is_file() and digest(source) == pin,
        f'Missing or corrupt archive: {pin}',
    )
    dest.mkdir()
    seen = set()
    with tarfile.open(source, 'r:') as tar:
        for member in tar:
            path = Path(member.name)
            check(
                member.name == path.as_posix()
                and path.parts
                and not path.is_absolute()
                and '..' not in path.parts
                and '\\' not in member.name
                and path not in seen
                and (member.isfile() or member.isdir())
                and not member.issparse(),
                f'Invalid archive member: {member.name}',
            )
            seen.add(path)
            target = dest / path
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(member) as stream, target.open('xb') as output:
                    shutil.copyfileobj(stream, output)


class SourceLinks(HTMLParser):
    def __init__(self, base):
        super().__init__()
        self.base = base
        self.urls = []

    def handle_starttag(self, tag, attrs):
        if tag == 'a':
            attributes = dict(attrs)
            url = attributes.get('href') or ''
            if 'download' in attributes or url.startswith(self.base):
                self.urls.append(url)


def editor(root, pin, base, keyring):
    files = release_sdk.signed_files(root, Path(), keyring)
    info = json.loads((root / 'inventory.json').read_bytes())
    sources = pin['sourceBase']
    check(
        info['schema'] == pin['schema'] == 1
        and info['commit'] == pin['commit']
        and info['artifactBase'] == base
        and info['sourceBase'] == sources
        and build_sdk.canonical_bases(sources),
        'Unexpected editor metadata',
    )
    pages = root / 'pages-site'
    paths = static_site.regular_files(pages)
    script = static_site.verify_vite_base(pages, base)
    compilers = pages / 'compilers'
    entries = json.loads((compilers / 'index.json').read_bytes())
    components = static_site.catalog_paths(compilers, entries)
    linux = compilers / 'linux'
    allowed = static_site.page_files(entries, paths, (linux / 'linux.sha256').read_text())
    check(paths == allowed | {'sw.js', '.nojekyll', 'compilers/linux/index.html'}, 'Unexpected editor files')
    check(info['pageBytes'] == sum((pages / p).stat().st_size for p in paths), 'Incorrect editor size')
    source_files = sorted((root / 'linux-sources').iterdir())
    links = SourceLinks(sources)
    links.feed((linux / 'index.html').read_text())
    links.close()
    check(
        all(p.is_file() for p in source_files)
        and sorted(links.urls) == [sources + p.name for p in source_files],
        'Inconsistent Linux source links',
    )
    sums = ''.join(
        f'{files[p.relative_to(root)]}  {p.name}\n' for p in source_files if p.name != 'SHA256SUMS'
    )
    check(sums and (root / 'linux-sources/SHA256SUMS').read_bytes() == sums.encode(), 'Invalid Linux sources')
    wabt = next(item for item in info['artifacts'] if item['path'].endswith('/wabt.js'))
    static_site.verify_vite_wabt(script, wabt, remote=True)
    expected_objects = {Path(wabt['path']): wabt['size']}
    for path, meta in components.items():
        key = Path('artifacts/sha256') / meta['sha256'] / Path(path).name
        check(
            expected_objects.setdefault(key, meta['size']) == meta['size'],
            f'Conflicting editor object size: {key}',
        )

    header, _, body = (pages / 'sw.js').read_bytes().partition(b'\n')
    check(header == static_site.offline_header(body), 'Inconsistent offline revision')
    shell = body.decode()

    def manifest_field(name):
        _, _, data = shell.partition(f'const {name} = ')
        value, end = json.JSONDecoder().raw_decode(data)
        check(data.startswith(';', end), 'Invalid offline manifest')
        return value

    check(
        manifest_field('files') == static_site.offline_files(pages, external_wabt=True),
        'Inconsistent offline manifest',
    )
    check(
        manifest_field('externalWabt')
        == {
            'url': base + wabt['sha256'] + '/wabt.js',
            'integrity': 'sha256-' + base64.b64encode(bytes.fromhex(wabt['sha256'])).decode(),
        },
        'Inconsistent WABT pin',
    )
    objects = {}
    for item in info['artifacts']:
        key = Path(item['path'])
        path = Path('objects') / key
        check(
            key not in objects
            and expected_objects.get(key) == item['size']
            and key == Path('artifacts/sha256') / item['sha256'] / key.name
            and files.get(path) == item['sha256']
            and (root / path).stat().st_size == item['size'],
            f'Invalid editor object: {key}',
        )
        objects[key] = item['sha256']
    check(objects.keys() == expected_objects.keys(), 'Incomplete editor inventory')
    expected = {Path('pages-site') / p for p in paths} | {p.relative_to(root) for p in source_files}
    expected.update(Path('objects') / p for p in objects)
    expected.update(map(Path, ('inventory.json', 'SHA256SUMS', 'SHA256SUMS.sig')))
    check(expected == files.keys(), 'Unexpected editor archive contents')
    return objects


def store_objects(store, objects, hashes):
    # Local no-overwrite rehearsal. Preflight every key before creating the first missing one.
    missing = []
    for key, sha in hashes.items():
        dest = store / key
        for parent in key.parents:
            folder = store / parent
            check(not folder.is_symlink() and (not folder.exists() or folder.is_dir()), f'Conflict: {folder}')
        if os.path.lexists(dest):
            check(not dest.is_symlink() and dest.is_file() and digest(dest) == sha, f'Conflict: {dest}')
        else:
            missing.append(key)
    for key in missing:
        dest = store / key
        dest.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
            copy = Path(temp) / 'object'
            shutil.copyfile(objects / key, copy)
            try:
                os.link(copy, dest)
            except FileExistsError:
                check(
                    not dest.is_symlink() and dest.is_file() and digest(dest) == hashes[key],
                    f'Conflict: {dest}',
                )


def assemble(inventory, archives, output, keyring, expected, store=None):
    raw = inventory.read_bytes()
    check(hashlib.sha256(raw).hexdigest() == expected, 'Stale release inventory')
    data = json.loads(raw)
    public = data['publicBase']
    base = data['artifactBase']
    check(
        data['schema'] == 1
        and build_sdk.canonical_bases(public, base)
        and base.endswith('/artifacts/sha256/'),
        'Invalid split destinations',
    )
    keyring = keyring.resolve()
    check(
        keyring.is_file() and not keyring.is_relative_to(archives.resolve()),
        'Use a separate keyring',
    )
    check(not os.path.lexists(output), 'Use a new assembly directory')
    selected = False
    hashes = {}
    source_manifests = {}
    ids = set()
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        stage = Path(temp) / 'release'
        pages = stage / 'pages-site'
        objects = stage / 'objects'
        pages.mkdir(parents=True)
        for pin in data['releases']:
            sha = pin['archiveSha256']
            asset = pin['assetId']
            check(type(asset) is int and asset > 0 and asset not in ids, 'Invalid or duplicate release asset')
            ids.add(asset)
            check(re.fullmatch('[a-f0-9]{40}', pin['commit']), 'Invalid commit pin')
            root = Path(temp) / 'archive'
            extract(archives, sha, root)
            if pin['kind'] == 'sdk':
                version = pin['version']
                check(build_sdk.VERSION.fullmatch(version), 'Invalid SDK version')
                bases = {'publicBase': public, 'artifactBase': base, 'playgroundBase': pin['playgroundBase']}
                check(build_sdk.canonical_bases(bases['playgroundBase']), 'Invalid editor destination')
                release, items = release_sdk.verify(root, version, bases, keyring)
                info = json.loads((root / release / 'release.json').read_bytes())
                check(
                    info['commit'] == pin['commit'] and info.get('schema', 1) == pin['schema'],
                    'Unexpected SDK metadata',
                )
                check(
                    info.get('artifactBase') != public + 'artifacts/sha256/' and 'artifactBase' in info,
                    'Single-host SDK requires a retained same-origin artifact tree',
                )
                check(not (pages / release).exists(), 'Conflicting SDK versions')
                (pages / 'sdk').mkdir(exist_ok=True)
                (root / release).rename(pages / release)
                sums = pages / release / 'SHA256SUMS'
                source = root
            else:
                check(pin['kind'] == 'editor', 'Unexpected archive type')
                items = editor(root, pin, base, keyring)
                source_base = pin['sourceBase']
                manifest = digest(root / 'linux-sources/SHA256SUMS')
                check(
                    source_manifests.setdefault(source_base, manifest) == manifest,
                    f'Conflicting Linux sources: {source_base}',
                )
                if sha == data['editor']:
                    check(not selected, 'Duplicate editor selection')
                    selected = True
                    for path in (root / 'pages-site').iterdir():
                        path.rename(pages / path.name)
                sources = stage / 'sources' / sha
                sources.parent.mkdir(exist_ok=True)
                (root / 'linux-sources').rename(sources)
                sums = root / 'SHA256SUMS'
                source = root / 'objects'
            check(digest(sums) == pin['sumsSha256'], 'Unexpected checksum manifest')
            for path, value in items.items():
                if path in hashes:
                    check(hashes[path] == value, f'Conflicting object: {path}')
                    continue
                dest = objects / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                (source / path).rename(dest)
                hashes[path] = value
            shutil.rmtree(root)
        check(selected, 'Missing selected editor')
        for folder, limit in [(pages, 'maxPagesBytes'), (objects, 'maxObjectBytes')]:
            total = sum((folder / path).stat().st_size for path in static_site.regular_files(folder))
            check(total <= data[limit], f'Exceeded {limit}')
        check(digest(inventory) == expected, 'Stale release inventory')
        if store:
            store_objects(store, objects, hashes)
        check(digest(inventory) == expected, 'Stale release inventory')
        (stage / 'retained.json').write_bytes(raw)
        stage.rename(output)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('inventory', type=Path)
    cli.add_argument('archives', type=Path)
    cli.add_argument('output', type=Path)
    cli.add_argument('--keyring', type=Path, required=True)
    cli.add_argument('--inventory-sha256', required=True)
    cli.add_argument('--object-store', type=Path)
    args = cli.parse_args()
    assemble(
        args.inventory, args.archives, args.output, args.keyring, args.inventory_sha256, args.object_store
    )
