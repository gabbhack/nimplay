import hashlib
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from linux_notices import source_tag
from publish_linux_sources import publish


class LinuxReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.kernel = self.folder / 'linux-test.tar.xz'
        self.kernel.write_bytes(b'kernel')
        digest = hashlib.sha256(self.kernel.read_bytes()).hexdigest()
        (self.folder / 'SHA256SUMS').write_text(f'{digest}  {self.kernel.name}\n')
        self.assets = [
            {'name': f.name, 'digest': 'sha256:' + hashlib.sha256(f.read_bytes()).hexdigest()}
            for f in self.folder.iterdir()
        ]

    @patch('publish_linux_sources.subprocess')
    def test_create_once_and_verify_even_on_reuse(self, cli):
        cli.run.return_value.returncode = 1
        cli.check_output.return_value = json.dumps({'draft': False, 'assets': self.assets})
        publish(self.folder, 'owner/project', 'abc')
        create = cli.run.call_args.args[0]
        self.assertIn('create', create)
        self.assertIn(source_tag(self.folder), create)
        self.assertIn('--latest=false', create)
        self.assertIn(self.kernel, create)
        self.assertIn(self.folder / 'SHA256SUMS', create)
        cli.run.return_value.returncode = 0
        cli.run.reset_mock()
        publish(self.folder, 'owner/project', 'abc')
        cli.run.assert_called_once()
        changed = [*self.assets[:-1], {**self.assets[-1], 'digest': 'sha256:' + '0' * 64}]
        for draft, assets in [(True, self.assets), (False, self.assets[1:]), (False, changed)]:
            cli.check_output.return_value = json.dumps({'draft': draft, 'assets': assets})
            with self.assertRaisesRegex(SystemExit, 'release'):
                publish(self.folder, 'owner/project', 'abc')

    @patch('publish_linux_sources.subprocess')
    def test_corrupt_artifact_stops_before_upload(self, cli):
        self.kernel.write_bytes(b'changed')
        with self.assertRaisesRegex(SystemExit, 'SHA256SUMS'):
            publish(self.folder, 'owner/project', 'abc')
        cli.run.assert_not_called()
