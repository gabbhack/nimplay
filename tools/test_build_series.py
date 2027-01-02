import hashlib
import shutil
import subprocess
import tarfile
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


class ShardTest(unittest.TestCase):
    def test_existing_distribution_is_not_reused_or_removed(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            tools = root / 'tools'
            tools.mkdir()
            occupied = root / 'build/nim-distribution'
            occupied.mkdir(parents=True)
            shutil.copy(Path(__file__).with_name('build-series.sh'), tools)
            archive = root / 'build/nim-2.4.4-linux_x64.tar.xz'
            with tarfile.open(archive, 'w:xz') as tar:
                tar.addfile(tarfile.TarInfo('nim-2.4.4/marker'))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            (tools / 'nim.sha256').write_text(f'{digest}  2026-01-01-test/{archive.name}\n')
            (tools / 'build.py').write_text(
                'import os, pathlib\n'
                'nim = pathlib.Path(os.environ["PATH"].split(":")[0]).parent\n'
                'assert (nim / "marker").exists()\n'
            )
            subprocess.run(['tools/build-series.sh', '2.4', '--no-index'], check=True, cwd=root)
            self.assertEqual(set(occupied.parent.iterdir()), {occupied, archive})
