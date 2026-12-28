"""Verify a signed SDK tree and optionally install it on a static host without replacing versions."""

import argparse
import base64
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from build_sdk import VERSION, tag


def check(ok, message):
    if not ok:
        raise SystemExit(message)


def inventory(root):
    files = {}
    for path in sorted(root.rglob('*')):
        check(not path.is_symlink(), f'Unexpected link: {path}')
        if not path.is_dir():
            check(path.is_file() and path.stat().st_size, f'Invalid SDK file: {path}')
            files[path.relative_to(root)] = hashlib.sha256(path.read_bytes()).hexdigest()
    return files


def verify(root, version, base, keyring):
    release = Path('sdk') / version
    sums = release / 'SHA256SUMS'
    signature = release / 'SHA256SUMS.sig'
    # gpgv uses only the explicitly pinned keyring. Never import keys from the release.
    subprocess.run(['gpgv', '--keyring', keyring, root / signature, root / sums], check=True)
    files = inventory(root)
    expected = ''.join(
        f'{digest}  {path.as_posix()}\n' for path, digest in files.items() if path not in (sums, signature)
    )
    check(expected.encode() == (root / sums).read_bytes(), 'SDK contents do not match the signed checksums.')
    directory = root / release
    info = json.loads((directory / 'release.json').read_bytes())
    js = (directory / 'nimplay.min.js').read_bytes()
    url = f'{base}sdk/{version}/nimplay.min.js'
    sri = 'sha384-' + base64.b64encode(hashlib.sha384(js).digest()).decode('ascii')
    check(info['version'] == version and info['url'] == url, 'Unexpected SDK version or URL.')
    check(info['integrity'] == sri and info['size'] == len(js), 'Unexpected SDK hash or size.')
    check((directory / 'snippet.txt').read_text() == tag(url, sri), 'Unexpected installation snippet.')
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
        artifacts and all(p in artifacts or p.is_relative_to(release) for p in files), 'Unexpected SDK tree.'
    )
    return release, artifacts


def install(root, dest, release, artifacts):
    # Preflight the entire destination before adding anything. A partial upload
    # can leave unreferenced components, but never a partially visible release.
    target = dest / release
    installed = target.exists()
    if installed:
        check(inventory(target) == inventory(root / release), f'Immutable version already exists: {target}')
    missing = []
    for path, digest in artifacts.items():
        existing = dest / path
        if existing.exists():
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
    parser.add_argument('--version', required=True)
    parser.add_argument('--public-base', required=True)
    parser.add_argument('--publish-to', type=Path, help='existing dedicated directory on a static host')
    args = parser.parse_args()
    if not VERSION.fullmatch(args.version):
        parser.error('Expected an exact SDK version X.Y.Z')
    site = args.site.resolve()
    keyring = args.keyring.resolve()
    check(keyring.is_file() and not keyring.is_relative_to(site), 'Use a separate trusted SDK keyring.')
    if args.publish_to:
        dest = args.publish_to.resolve(strict=True)
        check(not dest.is_relative_to(site) and not site.is_relative_to(dest), 'Use a separate destination.')
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            stage = Path(tmp) / 'candidate'
            shutil.copytree(site, stage, symlinks=True)
            release, artifacts = verify(stage, args.version, args.public_base, keyring)
            install(stage, dest, release, artifacts)
    else:
        verify(site, args.version, args.public_base, keyring)
    print(f'Verified SDK {args.version}')


if __name__ == '__main__':
    main()
