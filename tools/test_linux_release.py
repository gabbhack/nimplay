import hashlib
import io
import json
import tarfile
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import linux_notices
import static_site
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
            {
                'name': f.name,
                'digest': 'sha256:' + hashlib.sha256(f.read_bytes()).hexdigest(),
                'state': 'uploaded',
            }
            for f in self.folder.iterdir()
        ]
        self.release = {'draft': False, 'tag_name': source_tag(self.folder), 'assets': self.assets}

    @patch('publish_linux_sources.subprocess')
    def test_create_once_and_verify_even_on_reuse(self, cli):
        cli.run.return_value.returncode = 1
        cli.check_output.return_value = json.dumps(self.release)
        publish(self.folder, 'owner/project', 'abc')
        create = cli.run.call_args.args[0]
        self.assertIn('create', create)
        self.assertIn(source_tag(self.folder), create)
        self.assertEqual(create[create.index('--target') + 1], 'abc')
        self.assertIn('--latest=false', create)
        self.assertIn(self.kernel, create)
        self.assertIn(self.folder / 'SHA256SUMS', create)
        cli.run.return_value.returncode = 0
        cli.run.return_value.stdout = json.dumps({'isDraft': False})
        cli.run.reset_mock()
        publish(self.folder, 'owner/project', 'abc')
        cli.run.assert_called_once()
        changed = [*self.assets[:-1], {**self.assets[-1], 'digest': 'sha256:' + '0' * 64}]
        for draft, assets in [(True, self.assets), (False, self.assets[1:]), (False, changed)]:
            cli.check_output.return_value = json.dumps({**self.release, 'draft': draft, 'assets': assets})
            with self.assertRaisesRegex(SystemExit, 'release'):
                publish(self.folder, 'owner/project', 'abc')
        self.assertTrue(all(call.args[0][2] == 'view' for call in cli.run.call_args_list))

    @patch('publish_linux_sources.subprocess')
    def test_corrupt_artifact_stops_before_upload(self, cli):
        self.kernel.write_bytes(b'changed')
        with self.assertRaisesRegex(SystemExit, 'SHA256SUMS'):
            publish(self.folder, 'owner/project', 'abc')
        cli.run.assert_not_called()

    @patch('publish_linux_sources.subprocess')
    def test_interrupted_upload_resumes_before_publication(self, cli):
        cli.run.return_value.returncode = 0
        cli.run.return_value.stdout = json.dumps({'isDraft': True, 'databaseId': 7})
        draft = {**self.release, 'draft': True, 'target_commitish': 'old-workflow'}
        cli.check_output.side_effect = [
            json.dumps({**draft, 'assets': [a for a in self.assets if a['name'] == 'SHA256SUMS']}),
            json.dumps(draft),
            json.dumps(self.release),
        ]
        publish(self.folder, 'owner/project', 'abc')
        view, upload, edit = [call.args[0] for call in cli.run.call_args_list]
        self.assertIn('view', view)
        self.assertIn('upload', upload)
        self.assertIn(self.kernel, upload)
        self.assertNotIn(self.folder / 'SHA256SUMS', upload)
        self.assertNotIn('--clobber', upload)
        self.assertIn('edit', edit)
        self.assertEqual(edit[edit.index('--target') + 1], 'abc')
        self.assertIn('--draft=false', edit)
        self.assertIn('--latest=false', edit)
        self.assertEqual(cli.check_output.call_args_list[0].args[0][-1], 'repos/owner/project/releases/7')
        self.assertTrue(cli.check_output.call_args.args[0][-1].endswith('/tags/' + source_tag(self.folder)))

    @patch('publish_linux_sources.subprocess')
    def test_partial_asset_is_retried_and_bad_digest_blocks_publication(self, cli):
        cli.run.return_value.returncode = 0
        cli.run.return_value.stdout = json.dumps({'isDraft': True, 'databaseId': 7})
        draft = {**self.release, 'draft': True}
        cli.check_output.side_effect = [
            json.dumps(
                {**draft, 'assets': [{**self.assets[0], 'state': state, 'digest': None}, self.assets[1]]}
            )
            for state in ('starter', 'uploaded')
        ]
        with self.assertRaisesRegex(SystemExit, 'release'):
            publish(self.folder, 'owner/project', 'abc')
        view, upload = [call.args[0] for call in cli.run.call_args_list]
        self.assertIn('view', view)
        self.assertIn('--clobber', upload)
        self.assertIn(self.folder / self.assets[0]['name'], upload)
        self.assertNotIn(self.folder / self.assets[1]['name'], upload)

    def test_old_local_links_require_rebuilding_the_catalog(self):
        linux = self.folder / 'public/compilers/linux'
        linux.mkdir(parents=True)
        (linux / 'sources').mkdir()
        (linux / 'index.html').write_text('<a href="sources/SHA256SUMS" download>SHA256SUMS</a>')
        with (
            patch.object(static_site, 'ROOT', self.folder),
            self.assertRaisesRegex(SystemExit, 'python3 tools/build.py index'),
        ):
            static_site.build()
        self.assertFalse((self.folder / 'dist/compilers').exists())

    def test_busybox_recipe_is_reproducible_and_excludes_other_aports(self):
        rev = linux_notices.BUSYBOX_REV
        prefix = f'aports-{rev}/main/'
        output = self.folder / 'sources'
        output.mkdir()
        with tarfile.open(self.folder / f'aports-{rev}.tar.gz', 'w:gz') as tar:
            for name in ('busybox/APKBUILD', 'busybox/fix.patch', 'busybox-extras/APKBUILD'):
                entry = tarfile.TarInfo(prefix + name)
                entry.size = len(name)
                tar.addfile(entry, io.BytesIO(name.encode()))
        with patch.object(linux_notices, 'CACHE', self.folder), patch.object(linux_notices, 'fetch') as fetch:
            linux_notices.busybox_recipe(output)
            self.assertEqual(
                fetch.call_args.args[0], f'https://codeload.github.com/alpinelinux/aports/tar.gz/{rev}'
            )
            recipe = output / linux_notices.BUSYBOX_RECIPE
            first = recipe.read_bytes()
            self.assertEqual(first[4:8], bytes(4))  # Zero gzip timestamp keeps the release tag stable.
            linux_notices.busybox_recipe(output)
            self.assertEqual(first, recipe.read_bytes())
        with tarfile.open(recipe) as tar:
            self.assertEqual(tar.getnames(), [prefix + 'busybox/APKBUILD', prefix + 'busybox/fix.patch'])
            self.assertEqual(tar.extractfile(prefix + 'busybox/fix.patch').read(), b'busybox/fix.patch')
