"""Rehearse release retention with tiny local signed archives and disposable keys."""

import base64
import hashlib
import json
import os
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_sdk
import linux
import linux_notices
import release_sdk
import static_site
import wasi
from assemble_releases import assemble, digest, extract, store_objects
from build import metadata

BASE = 'https://static.example.org/play/'
CDN = 'https://cdn.example.org/artifacts/sha256/'
SOURCES = 'https://example.org/releases/linux/'
COMMIT = '4' * 40


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)


def fixture(root, version, kind, source, links, issue):
    sdk = kind == 'sdk'
    dest = root / ('sdk/' + version if sdk else 'pages-site')
    artifacts = root if sdk else root / 'objects'

    def component(name, content):
        sha = hashlib.sha256(content.encode()).hexdigest()
        path = artifacts / 'artifacts/sha256' / sha / name
        write(path, content)
        return metadata(path.parent, [name])[name]

    files = {
        name: component(name, version + name) for name in ('nim.js', 'nim.data', 'nim.wasm', *wasi.FILES)
    }
    entry = dict(id='2.4.4', version='2.4.4', formats=[], engine='Nim', files=files)
    if sdk:
        for path in ('nimplay.min.d.ts', *build_sdk.support_files(['2.4.4'])):
            write(dest / path, 'fixture')
        write(dest / 'nimplay.min.js', build_sdk.banner(version, [entry]))
        write(dest / 'nimplay-embed.min.js', build_sdk.banner(version, [entry], BASE))
        info = build_sdk.manifest(
            dest, version, dict(publicBase=BASE, artifactBase=CDN, playgroundBase=BASE), COMMIT, [entry]
        )
        write(dest / 'release.json', json.dumps(info))
        for name, content in build_sdk.examples(info):
            write(dest / name, content)
        return dest, dict(version=version, playgroundBase=BASE, schema=2)
    for name in wasi.FILES:
        files[name]['folder'] = 'wasi'
    chunks = {
        f'assets/{chunk}-xx.js' for chunk in ('index', 'format-worker', 'workspace', 'worker', 'share-v1')
    }
    chunks.add('assets/index-xx.css')
    entry['linux'] = {
        name: {**component(name, name), 'layer': layer}
        for layer, names in linux.LAYERS.items()
        for name in names
    }
    devel = dict(entry, id='devel', revision='a' * 40, files=files.copy())
    if issue == 'revision':
        devel['revision'] = 'stale'
    elif issue == 'frontend':
        del devel['files']['nim.wasm']
    elif issue == 'wasi':
        del devel['files']['wasi.js']
    elif issue == 'shared':
        # The second local path still gives the correct size for the same object.
        devel['files']['nim.js'] = dict(files['nim.js'], size=1)
    entries = [devel, entry]
    for file in static_site.page_files(entries, chunks, 'a b /package.apk'):
        write(dest / file, version)
    write(dest / 'compilers/linux/linux.sha256', 'a b /package.apk')
    write(dest / 'compilers/index.json', json.dumps(entries))
    write(dest / '.nojekyll', '')
    archive = root / 'linux-sources/archive'
    write(archive, source)
    write(archive.parent / 'SHA256SUMS', digest(archive) + '  archive\n')
    linux_notices.source_page(dest / 'compilers/linux', [Path(name) for name in links], SOURCES, COMMIT)
    for name in ('nimpretty.js', 'nimpretty.wasm', 'wabt.js'):
        files[name] = component(name, name)
    fmt = {name: files[name] for name in ('nimpretty.js', 'nimpretty.wasm')}
    write(dest / 'compilers/nimpretty/manifest.json', json.dumps(dict(files=fmt)))
    wabt = files['wabt.js']['sha256']
    size = 1 if issue == 'size' else files['wabt.js']['size']
    expected = '0' * 64 if issue == 'sha256' else wabt
    address = '0' * 64 if issue == 'url' else wabt
    suffix = f'"{address}"+"/wabt.js"' if version == '1.0.0' else f'`{address}/wabt.js`'
    for chunk in ('index', 'format-worker'):
        base = 'https://old.example.org/artifacts/sha256/' if chunk == issue else CDN
        script = f'const base = "{base}";'
        if chunk == 'index':
            script += f'new C("wabt.js",local,{{size:{size},sha256:`{expected}`}},base+{suffix})'
        write(dest / f'assets/{chunk}-xx.js', script)
    static_site.offline(
        dest,
        dict(
            url=CDN + wabt + '/wabt.js', integrity='sha256-' + base64.b64encode(bytes.fromhex(wabt)).decode()
        ),
    )
    # Sign the final files with a shell generated before the catalog or asset changed.
    if issue == 'shell-digest':
        write(dest / 'compilers/index.json', json.dumps(entries, indent=2))
    elif issue == 'shell-path':
        (dest / 'assets/worker-xx.js').rename(dest / 'assets/worker-yy.js')
    elif issue == 'shell-revision':
        worker = dest / 'sw.js'
        body = worker.read_text().split('\n', 1)[1]
        write(worker, 'const revision = "' + '0' * 64 + '";\n' + body)
    info = dict(
        schema=1,
        commit=COMMIT,
        artifactBase=CDN,
        sourceBase=SOURCES,
        artifacts=build_sdk.artifacts([entry, {'files': entry['linux']}]),
        pageBytes=sum((dest / p).stat().st_size for p in static_site.regular_files(dest)),
    )
    write(root / 'inventory.json', json.dumps(info))
    return root, dict(sourceBase=SOURCES, schema=1)


class Retention(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.archives = self.root / 'archives'
        self.archives.mkdir()

    def test_shared_sdk_component_size(self):
        dest, _ = fixture(self.root, '1.0.0', 'sdk', None, (), None)
        (first,) = json.loads((dest / 'release.json').read_bytes())['catalog']
        second = dict(first, id='2.4.2', version='2.4.2', files=first['files'].copy())
        entries = [first, second]
        self.assertEqual(build_sdk.artifacts(entries), build_sdk.artifacts([first]))
        # The last entry still matches the file, so keeping only its size would hide the conflict.
        first['files']['wasi.js'] = dict(first['files']['wasi.js'], size=1)
        build_sdk.validate_catalog(entries)
        with self.assertRaisesRegex(SystemExit, r'Conflicting SDK component size: .*/wasi\.js'):
            build_sdk.artifacts(entries)

    def test_recovery(self):
        env = dict(os.environ, GNUPGHOME=str(self.root))
        self.addCleanup(subprocess.run, ['gpgconf', '--kill', 'gpg-agent'], env=env)

        def gpg(*args):
            return subprocess.check_output(['gpg', '--batch', '--no-options', *args], env=env)

        gpg(
            '--pinentry-mode',
            'loopback',
            '--passphrase',
            '',
            '--quick-generate-key',
            'test@example.invalid',
            'ed25519',
            'sign',
            '1d',
        )
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(self.root)
        keyring = Path('keys.gpg')
        keyring.write_bytes(gpg('--export', 'test@example.invalid'))

        def record(version, kind, asset_id, source='source', links=('archive',), issue=None):
            root = self.root / (kind + version)
            dest, fields = fixture(root, version, kind, source, links, issue)
            sums = dest / 'SHA256SUMS'
            write(
                sums,
                ''.join(f'{sha}  {path.as_posix()}\n' for path, sha in release_sdk.inventory(root).items()),
            )
            gpg('--detach-sign', sums)
            archive = self.root / 'release.tar'
            with tarfile.open(archive, 'w') as tar:
                for part in root.iterdir():
                    tar.add(part, arcname=part.name)
            sha = digest(archive)
            archive.rename(self.archives / (sha + '.tar'))
            return dict(
                kind=kind,
                commit=COMMIT,
                assetId=asset_id,
                archiveSha256=sha,
                sumsSha256=digest(sums),
                **fields,
            )

        records = [
            record('1.0.0', 'editor', 1),
            record('1.0.0', 'sdk', 2),
            record('1.0.1', 'editor', 3),
            record('1.0.1', 'sdk', 4),
        ]
        inventory = self.root / 'approved.json'
        store = self.root / 'store'
        data = dict(schema=1, publicBase=BASE, artifactBase=CDN, maxPagesBytes=5000000, maxObjectBytes=50000)

        def restore(name, revision, pins):
            write(inventory, json.dumps(dict(data, editor=revision['archiveSha256'], releases=pins)))
            output = self.root / name
            # A bare keyring name must resolve from the caller's directory, independent of GnuPG's home.
            with patch.dict(os.environ, GNUPGHOME=str(self.archives)):
                assemble(inventory, self.archives, output, keyring, digest(inventory), store)
            return output

        conflict = record('1.0.2', 'editor', 5, source='new sources')
        with self.assertRaisesRegex(SystemExit, 'Conflicting Linux sources'):
            restore('blocked', records[0], [*records, conflict])
        with patch('build_sdk.gzip.compress', side_effect=[b'sdk', b'']):
            invalid = record('1.0.2', 'sdk', 6)
        with self.assertRaisesRegex(SystemExit, 'Invalid SDK gzipSize'):
            restore('blocked', records[0], [records[0], invalid])
        # Both signed checksum lists omit the missing part, but the page still advertises it.
        for i, links in enumerate([(), ('archive', 'linux-7.3.8.tar.xz.01')], start=7):
            with self.subTest(links=links):
                invalid = record(f'1.0.{i}', 'editor', i, links=links)
                with self.assertRaisesRegex(SystemExit, 'Linux source link'):
                    restore('blocked', invalid, [invalid])
        errors = {
            'index': (ValueError, 'NIMPLAY_ARTIFACT_BASE'),
            'format-worker': (ValueError, 'NIMPLAY_ARTIFACT_BASE'),
            'size': (ValueError, 'WABT'),
            'sha256': (ValueError, 'WABT'),
            'url': (ValueError, 'WABT'),
            'revision': (ValueError, 'Invalid editor catalog'),
            'frontend': (ValueError, 'Invalid compiler frontend: devel'),
            'wasi': (ValueError, 'Invalid WASI manifest'),
            'shared': (SystemExit, 'Conflicting editor object size'),
            'shell-digest': (SystemExit, 'Inconsistent offline manifest'),
            'shell-path': (SystemExit, 'Inconsistent offline manifest'),
            'shell-revision': (SystemExit, 'Inconsistent offline revision'),
        }
        for i, (issue, (error, message)) in enumerate(errors.items(), start=9):
            with self.subTest(issue=issue):
                invalid = record(f'1.0.{i}', 'editor', i, issue=issue)
                with self.assertRaisesRegex(error, message):
                    restore(f'blocked-{issue}', invalid, [invalid])
                self.assertFalse((self.root / f'blocked-{issue}').exists())
        self.assertFalse((self.root / 'blocked').exists())
        self.assertFalse(store.exists())
        first = restore('first', records[0], records[:2])
        second = restore('second', records[2], records)
        # A verifier with a different zlib can produce different lengths for the same signed scripts.
        with patch('build_sdk.gzip.compress', side_effect=AssertionError('Recompressing signed scripts')):
            rollback = restore('rollback', records[0], records)
        self.assertEqual((rollback / 'pages-site/index.html').read_text(), '1.0.0')
        self.assertEqual((second / 'pages-site/index.html').read_text(), '1.0.1')
        self.assertEqual(
            release_sdk.inventory(rollback / 'pages-site/sdk'),
            release_sdk.inventory(second / 'pages-site/sdk'),
        )
        self.assertEqual(
            release_sdk.inventory(first / 'pages-site/sdk/1.0.0'),
            release_sdk.inventory(second / 'pages-site/sdk/1.0.0'),
        )
        self.assertEqual(release_sdk.inventory(rollback / 'objects'), release_sdk.inventory(store))
        with self.assertRaisesRegex(SystemExit, 'Stale'):
            assemble(inventory, self.archives, self.root / 'stale', keyring, '0' * 64)
        data['maxObjectBytes'] = 1
        with self.assertRaisesRegex(SystemExit, 'Exceeded'):
            restore('blocked', records[0], records)
        cached = self.archives / (records[1]['archiveSha256'] + '.tar')
        cached.write_text('broken cache')
        with self.assertRaisesRegex(SystemExit, 'corrupt'):
            restore('blocked', records[0], records)
        cached.unlink()
        with self.assertRaisesRegex(SystemExit, 'Missing'):
            restore('blocked', records[0], records)
        self.assertFalse((self.root / 'blocked').exists())

    def test_unsafe_archives(self):
        for i, name in enumerate(('../escape', '/absolute', 'link', 'duplicate')):
            with tarfile.open(self.root / 'sample', 'w') as tar:
                item = tarfile.TarInfo(name)
                if name == 'link':
                    item.type = tarfile.SYMTYPE
                tar.addfile(item)
                if name == 'duplicate':
                    tar.addfile(item)
            sha = digest(self.root / 'sample')
            (self.root / 'sample').rename(self.archives / (sha + '.tar'))
            with self.assertRaisesRegex(SystemExit, 'Invalid archive member'):
                extract(self.archives, sha, self.root / str(i))

    def test_interruption_and_conflict(self):
        objects = self.root / 'objects'
        store = self.root / 'store'
        for name in ('a', 'b'):
            write(objects / name, name)
        hashes = release_sdk.inventory(objects)
        with patch('os.link', side_effect=InterruptedError), self.assertRaises(InterruptedError):
            store_objects(store, objects, hashes)
        write(store / 'b', 'tampered')
        with self.assertRaisesRegex(SystemExit, 'Conflict'):
            store_objects(store, objects, hashes)
        self.assertFalse((store / 'a').exists())
        (store / 'b').unlink()
        store_objects(store, objects, hashes)
        store_objects(store, objects, hashes)
        self.assertEqual(release_sdk.inventory(store), hashes)


if __name__ == '__main__':
    unittest.main()
