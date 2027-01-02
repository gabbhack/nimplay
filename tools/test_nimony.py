import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from nimony import patch_nifbuilder


class NifBuilderTest(unittest.TestCase):
    def test_escape_file_spaces_once(self):
        old = 'for c in file:\n      if c.needsEscape:'
        fixed = "for c in file:\n      if c == ' ' or c.needsEscape:"
        head = fixed + ' # a space would end the file name'
        with TemporaryDirectory() as tmp:
            builder = Path(tmp) / 'nifbuilder.nim'
            for source, expected in [(old, fixed), (head, head)]:
                builder.write_text(source)
                patch_nifbuilder(builder)
                self.assertEqual(builder.read_text(), expected)
            for source in ['for c in file:\n      if unknown:', old + old, old + head, head + head]:
                builder.write_text(source)
                with self.assertRaisesRegex(SystemExit, 'Recheck NIF line-info escaping'):
                    patch_nifbuilder(builder)
