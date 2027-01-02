import base64
import hashlib
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from previous_site import restore


class PreviousSiteTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dest = Path(tmp.name) / 'previous'
        self.origin = 'https://example.org/saved/'
        self.files = {'index.html': b'editor', 'compilers/wasi/runtime.gz': b'wasi'}
        component = {'folder': 'wasi', 'sha256': hashlib.sha256(b'wasi').hexdigest()}
        self.files['compilers/index.json'] = json.dumps(
            [{'id': '2.4.4', 'files': {'runtime.gz': component}}, {'id': 'devel'}]
        ).encode()
        self.shell = {
            name: 'sha256-' + base64.b64encode(hashlib.sha256(self.files[name]).digest()).decode()
            for name in ('index.html', 'compilers/index.json')
        }

    def recover(self):
        script = f'const files = {json.dumps(self.shell)};\n// offline'
        revision = hashlib.sha256(script.encode()).hexdigest()
        self.files['sw.js'] = f'const revision = "{revision}";\n{script}'.encode()

        def download(url):
            self.assertTrue(url.startswith(self.origin))
            return self.files[url.removeprefix(self.origin)]

        with patch('previous_site.download', side_effect=download):
            restore(self.origin, self.dest)

    def test_recovers_the_shell_and_upgrade_compiler(self):
        self.recover()
        for name, data in self.files.items():
            self.assertEqual((self.dest / name).read_bytes(), data)

    def test_rejects_mixed_deployments(self):
        self.files['compilers/wasi/runtime.gz'] = b'changed'
        with self.assertRaisesRegex(SystemExit, 'runtime.gz'):
            self.recover()

    def test_rejects_paths_outside_the_snapshot(self):
        self.shell['../escape'] = self.shell['index.html']
        with self.assertRaisesRegex(SystemExit, 'escape'):
            self.recover()
