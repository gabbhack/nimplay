"""Verify a signed SDK tree and optionally install it on a static host without replacing versions."""

import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path

from build_sdk import VERSION, destinations, examples, manifest, sri, support_files, tag, validate_catalog


def check(ok, message):
    if not ok:
        raise SystemExit(message)


def inventory(root):
    files = {}
    for path in sorted(root.rglob('*')):
        check(not path.is_symlink(), f'Unexpected link: {path}')
        if not path.is_dir():
            check(
                path.is_file() and (path.stat().st_size or path == root / 'pages-site/.nojekyll'),
                f'Invalid release file: {path}',
            )
            files[path.relative_to(root)] = hashlib.sha256(path.read_bytes()).hexdigest()
    return files


def signed_files(root, release, keyring):
    sums = release / 'SHA256SUMS'
    signature = release / 'SHA256SUMS.sig'
    # gpgv uses only the explicitly pinned keyring. Never import keys from the release.
    subprocess.run(['gpgv', '--keyring', keyring, root / signature, root / sums], check=True)
    files = inventory(root)
    expected = ''.join(
        f'{digest}  {path.as_posix()}\n' for path, digest in files.items() if path not in (sums, signature)
    )
    check(expected.encode() == (root / sums).read_bytes(), 'SDK contents do not match the signed checksums.')
    return files


def signed_gzip_size(script):
    # Keep the signed build measurement because gzip lengths vary across zlib versions.
    size = script.get('gzipSize') if isinstance(script, dict) else None
    check(type(size) is int and size > 0, 'Invalid SDK gzipSize.')
    return size


def verify(root, version, bases, keyring):
    release = Path('sdk') / version
    files = signed_files(root, release, keyring)
    directory = root / release
    info = json.loads((directory / 'release.json').read_bytes())
    versions = info.get('nimVersions')
    check(
        isinstance(versions, list)
        and versions
        and all(isinstance(v, str) and VERSION.fullmatch(v) for v in versions),
        'Invalid SDK compiler versions.',
    )
    required = {
        'release.json',
        'SHA256SUMS',
        'SHA256SUMS.sig',
        'nimplay.min.js',
        'nimplay.min.d.ts',
        'snippet.txt',
        'index.html',
        'example.js',
        *support_files(versions),
    }
    if 'schema' in info:
        check(info['schema'] == 2, 'Unsupported SDK release schema.')
        required.update(('nimplay-embed.min.js', 'embed-snippet.txt', 'embed.html'))
    for path in required:
        check(release / path in files, f'Missing required SDK file: {path}')
    base = bases['publicBase']
    if 'schema' in info:
        commit = info.get('commit')
        check(isinstance(commit, str) and re.fullmatch('[a-f0-9]{40}', commit), 'Unexpected SDK commit.')
        entries = info.get('catalog')
        validate_catalog(entries)
        expected = manifest(
            directory,
            version,
            bases,
            commit,
            entries,
            sdk_gzip_size=signed_gzip_size(info),
            embed_gzip_size=signed_gzip_size(info.get('embed')),
        )
        check(info == expected, 'Unexpected SDK release manifest.')
        for name, content in examples(expected):
            required.add(name)
            check(release / name in files, f'Missing required SDK file: {name}')
            check((directory / name).read_bytes() == content.encode(), f'Unexpected SDK example: {name}')
    else:
        # Original SDK-only releases used relative artifacts and had no editor destination.
        check(
            bases['artifactBase'] == base + 'artifacts/sha256/' and bases['playgroundBase'] == base,
            'Unexpected SDK-only release destinations.',
        )
        js = (directory / 'nimplay.min.js').read_bytes()
        url = f'{base}sdk/{version}/nimplay.min.js'
        check(info['version'] == version and info['url'] == url, 'Unexpected SDK version or URL.')
        check(info['integrity'] == sri(js) and info['size'] == len(js), 'Unexpected SDK hash or size.')
        check(
            (directory / 'snippet.txt').read_text() == tag(url, sri(js)), 'Unexpected installation snippet.'
        )
    artifacts = {}
    for item in info['artifacts']:
        path = Path(item['path'])
        digest = files.get(path)
        check(
            digest
            and path == Path('artifacts/sha256') / digest / path.name
            and item['sha256'] == digest
            and (root / path).stat().st_size == item['size'],
            f'Invalid component: {path}',
        )
        artifacts[path] = digest
    check(
        artifacts and files.keys() == artifacts.keys() | {release / p for p in required},
        'Unexpected SDK tree.',
    )
    return release, artifacts


def install(root, dest, release, artifacts):
    # Preflight the entire destination before adding anything. A partial upload
    # can leave unreferenced components, but never a partially visible release.
    device = root.stat().st_dev

    def present(path, kind):
        try:
            entry = path.lstat()
        except FileNotFoundError:
            return False
        check(kind(entry.st_mode) and entry.st_dev == device, f'Conflict: {path}')
        return True

    # Check ancestors first so even a dangling link is rejected before any writes.
    for parent in sorted({p for path in (release, *artifacts) for p in path.parents}):
        present(dest / parent, stat.S_ISDIR)
    target = dest / release
    installed = present(target, stat.S_ISDIR)
    if installed:
        check(inventory(target) == inventory(root / release), f'Immutable version already exists: {target}')
    missing = []
    for path, digest in artifacts.items():
        existing = dest / path
        if present(existing, stat.S_ISREG):
            check(hashlib.sha256(existing.read_bytes()).hexdigest() == digest, f'Conflict: {existing}')
        else:
            missing.append(path)
    for path in missing:
        (dest / path).parent.mkdir(parents=True, exist_ok=True)
        os.link(root / path, dest / path)
    if not installed:
        target.parent.mkdir(parents=True, exist_ok=True)
        (root / release).rename(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('site', type=Path)
    parser.add_argument('--keyring', required=True, type=Path)
    parser.add_argument('--publish-to', type=Path, help='existing dedicated directory on a static host')
    args, bases = destinations(parser)
    site = args.site.resolve()
    keyring = args.keyring.resolve()
    check(keyring.is_file() and not keyring.is_relative_to(site), 'Use a separate trusted SDK keyring.')
    if args.publish_to:
        check(not args.publish_to.is_symlink(), 'Use a real directory as the destination.')
        dest = args.publish_to.resolve(strict=True)
        check(dest.is_dir() and not dest.is_mount(), 'Use a subdirectory on the target filesystem.')
        check(not dest.is_relative_to(site) and not site.is_relative_to(dest), 'Use a separate destination.')
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            stage = Path(tmp) / 'candidate'
            shutil.copytree(site, stage, symlinks=True)
            release, artifacts = verify(stage, args.version, bases, keyring)
            install(stage, dest, release, artifacts)
    else:
        verify(site, args.version, bases, keyring)
    print(f'Verified SDK {args.version}')


if __name__ == '__main__':
    main()
