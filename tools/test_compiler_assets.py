import hashlib
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import static_site


class CompilerAssetsTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.site = Path(tmp.name)
        self.packages = self.site / 'compilers'
        self.catalog = self.packages / 'index.json'
        self.entries = []
        for version in ('2.4.4', 'devel'):
            entry = {'id': version, 'files': {}}
            if version == 'devel':
                entry['revision'] = 'f' * 40
            self.entries.append(entry)
            entry['files']['nim.js'] = self.write(version, 'nim.js', b'same')
            entry['files']['wasi.js'] = {**self.write('wasi', 'wasi.js', b'WASI'), 'folder': 'wasi'}
            entry['linux'] = {'kernel.gz': self.write('linux', 'kernel.gz', b'Linux')}
        self.catalog.write_text(json.dumps(self.entries))
        tool = self.write('nimpretty', 'nimpretty.js', b'format')
        (self.packages / 'nimpretty/manifest.json').write_text(json.dumps({'files': {'nimpretty.js': tool}}))

    def write(self, folder, name, data):
        path = self.packages / folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return {'size': len(data), 'sha256': hashlib.sha256(data).hexdigest()}

    def test_hash_paths_share_bytes_and_only_stable_tools_are_pinned(self):
        sums = static_site.compiler_assets(self.site)
        for folder, name, data in [
            ('2.4.4', 'nim.js', b'same'),
            ('devel', 'nim.js', b'same'),
            ('wasi', 'wasi.js', b'WASI'),
            ('linux', 'kernel.gz', b'Linux'),
            ('nimpretty', 'nimpretty.js', b'format'),
        ]:
            digest = hashlib.sha256(data).hexdigest()
            target = self.site / 'artifacts/sha256' / digest / name
            self.assertEqual(target.read_bytes(), data)
            self.assertFalse((self.packages / folder / name).exists())
        self.assertEqual(len(list((self.site / 'artifacts').glob('*/*/*'))), 4)
        self.assertEqual(
            sorted(sums), ['2.4.4/nim.js', 'linux/kernel.gz', 'nimpretty/nimpretty.js', 'wasi/wasi.js']
        )
        self.assertEqual(json.loads(self.catalog.read_bytes())[0]['artifacts'], 'sha256')

    def test_rejects_stale_metadata_before_publishing_immutable_bytes(self):
        self.write('devel', 'nim.js', b'edit')
        with self.assertRaisesRegex(SystemExit, 'devel/nim.js'):
            static_site.compiler_assets(self.site)

    def test_rejects_conflicting_shared_digests(self):
        self.entries[1]['files']['wasi.js']['sha256'] = '0' * 64
        self.catalog.write_text(json.dumps(self.entries))
        with self.assertRaisesRegex(SystemExit, 'wasi/wasi.js'):
            static_site.compiler_assets(self.site)

    def test_rejects_paths_outside_the_package(self):
        self.entries[0]['files']['../outside.js'] = self.entries[0]['files'].pop('nim.js')
        self.catalog.write_text(json.dumps(self.entries))
        with self.assertRaisesRegex(SystemExit, 'Invalid compiler artifact'):
            static_site.compiler_assets(self.site)
