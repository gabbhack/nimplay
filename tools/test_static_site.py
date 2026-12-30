"""Check static output using the local distribution and no external network."""

import base64
import copy
import hashlib
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import static_site
from common import ROOT

ARTIFACTS = 'http://127.0.0.1:8951/artifacts/sha256/'
SOURCES = 'https://example.org/releases/download/linux-1.0.0/'


def nimony_entry():
    tools = ('webparse', 'nimsem', 'shoggoth', 'jorogumo', 'lengc')
    names = ['stdlib.gz', *(tool + ext for tool in tools for ext in ('.js', '.wasm'))]
    files = {name: dict(size=1, sha256='a' * 64) for name in names}
    return dict(id='nimony', engine='Nimony', version='0.6.5', formats=[], files=files)


class SingleHost(unittest.TestCase):
    def test_stale_wabt(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ):
            root = Path(temp)
            for name in ('LICENSE', 'web', 'src', 'node_modules'):
                (root / name).symlink_to(ROOT / name)
            shutil.copytree(ROOT / 'public', root / 'public', ignore=shutil.ignore_patterns('compilers'))
            compilers = root / 'public/compilers'
            (compilers / 'wabt').mkdir(parents=True)
            (compilers / 'wabt/wabt.js').write_bytes(b'stale')
            for name in ('index.json', 'fflate.js'):
                shutil.copyfile(ROOT / 'dist/compilers' / name, compilers / name)
            dist = root / 'dist'
            (dist / 'assets').mkdir(parents=True)
            for name in ('index.html', 'assets/format-worker-test.js'):
                (dist / name).touch()
            expected = (ROOT / 'node_modules/wabt/index.js').read_bytes()
            size, digest = len(expected), hashlib.sha256(expected).hexdigest()
            script = dist / 'assets/index-test.js'
            pin = f'new C("wabt.js",local,{{size:{size},sha256:"{digest}"}})'
            os.environ.pop('NIMPLAY_ARTIFACT_BASE', None)
            os.environ.pop('NIMPLAY_SOURCE_BASE', None)
            with patch.object(static_site, 'ROOT', root):
                for bad in (pin.replace(str(size), '1', 1), pin.replace(digest, '0' * 64)):
                    script.write_text(bad)
                    with self.subTest(pin=bad), self.assertRaisesRegex(ValueError, 'WABT'):
                        static_site.build()
                script.write_text(pin)
                static_site.build()
            self.assertEqual((dist / 'compilers/wabt/wabt.js').stat().st_size, len(expected))
            sri = 'sha256-' + base64.b64encode(hashlib.sha256(expected).digest()).decode()
            self.assertIn(f'"compilers/wabt/wabt.js": "{sri}"', (dist / 'sw.js').read_text())


class SplitSite(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=ROOT)
        self.addCleanup(temp.cleanup)
        self.output = Path(temp.name)
        self.site = self.output / 'dist'
        shutil.copytree(ROOT / 'dist', self.site, copy_function=os.link)

    def test_inventory(self):
        static_site.split(self.site, self.output, ARTIFACTS, SOURCES)
        info = json.loads((self.output / 'inventory.json').read_bytes())
        pages = self.output / 'pages-site'
        objects = self.output / 'objects'
        self.assertEqual(info['pageBytes'], sum(p.stat().st_size for p in pages.rglob('*') if p.is_file()))
        shell = (pages / 'sw.js').read_text()
        self.assertIn('const externalWabt = {"url": "' + ARTIFACTS, shell)
        self.assertNotIn('compilers/wabt/wabt.js', shell.split('const externalWabt =')[0])
        self.assertTrue((pages / '.nojekyll').is_file())
        self.assertTrue((pages / 'compilers/fflate.js').is_file())
        self.assertEqual(len([p for p in objects.rglob('*') if p.is_file()]), len(info['artifacts']))
        for item in info['artifacts']:
            path = objects / item['path']
            data = path.read_bytes()
            self.assertEqual(path.parent.name, hashlib.sha256(data).hexdigest())
            self.assertEqual(len(data), item['size'])
            self.assertFalse(any((pages / 'compilers').rglob(path.name)))
        page = (pages / 'compilers/linux/index.html').read_text()
        for source in (self.site / 'compilers/linux/sources').iterdir():
            self.assertIn(f'href="{SOURCES}{source.name}"', page)
            self.assertTrue((self.output / 'linux-sources' / source.name).is_file())
            self.assertFalse((pages / source.relative_to(self.site)).exists())

    def test_unknown_file(self):
        (self.site / 'compilers/private.js').touch()
        with self.assertRaisesRegex(ValueError, 'Unclassified'):
            static_site.split(self.site, self.output, ARTIFACTS, SOURCES)

    def test_link(self):
        (self.site / 'compilers/link').symlink_to('index.json')
        with self.assertRaisesRegex(ValueError, 'link'):
            static_site.split(self.site, self.output, ARTIFACTS, SOURCES)

    def test_corrupt_bytes(self):
        for relative in ('wabt/wabt.js', 'nimpretty/nimpretty.wasm', 'linux/sources/SHA256SUMS'):
            with self.subTest(relative=relative):
                path = self.site / 'compilers' / relative
                path.unlink()
                path.write_bytes(b'changed')
                with self.assertRaises(ValueError):
                    static_site.split(self.site, self.output, ARTIFACTS, SOURCES)
                self.assertFalse((self.output / 'pages-site').exists())
                path.unlink()
                os.link(ROOT / 'dist/compilers' / relative, path)

    def test_bad_catalog(self):
        path = self.site / 'compilers/index.json'
        original = path.read_bytes()
        path.unlink()
        for issue in ('conflict', 'traversal', 'omission'):
            with self.subTest(issue=issue):
                entries = json.loads(original)
                if issue == 'conflict':
                    entries[0]['files']['wasi.js']['size'] += 1
                elif issue == 'traversal':
                    entries[0]['files']['wasi.js']['folder'] = '..'
                else:
                    del entries[0]['files']['stdlib.json']
                path.write_text(json.dumps(entries))
                with self.assertRaises((ValueError, SystemExit)):
                    static_site.split(self.site, self.output, ARTIFACTS, SOURCES)

    def test_invalid_destinations(self):
        for artifacts, sources in [
            (ARTIFACTS, ''),
            ('https://cdn.example.org/', SOURCES),
            ('http://invalid.example.org/artifacts/sha256/', SOURCES),
        ]:
            with self.assertRaises(ValueError):
                static_site.split(self.site, self.output, artifacts, sources)

    def test_editor_catalog(self):
        compilers = self.site / 'compilers'
        original = (compilers / 'index.json').read_bytes()
        for field, value in [('formats', ['bad format']), ('packageC', 1), ('revision', 'HEAD')]:
            with self.subTest(field=field):
                entries = json.loads(original)
                entries[0][field] = value
                with self.assertRaisesRegex(ValueError, 'Invalid editor catalog'):
                    static_site.catalog_paths(compilers, entries)

    def test_compiler_frontends(self):
        entries = json.loads((self.site / 'compilers/index.json').read_bytes())
        nim = next(e for e in entries if e['engine'] == 'Nim' and 'revision' not in e)
        nimony = nimony_entry()
        for stable, names in [(nim, ('nim.js', 'nim.data', 'nim.wasm')), (nimony, tuple(nimony['files']))]:
            dev = dict(stable, id='dev', revision='a' * 40, files=stable['files'].copy())
            dev['files'].pop('stdlib.json', None)
            static_site.validate_editor_catalog([stable, dev])
            for name in names:
                with self.subTest(engine=stable['engine'], missing=name):
                    files = dev['files'].copy()
                    del files[name]
                    with self.assertRaisesRegex(ValueError, 'Invalid compiler frontend: dev'):
                        static_site.validate_editor_catalog([stable, dict(dev, files=files)])
            for field, value in [('folder', stable['id']), ('layer', 'core')]:
                with self.subTest(engine=stable['engine'], field=field):
                    files = dev['files'].copy()
                    files[names[0]] = {**files[names[0]], field: value}
                    with self.assertRaisesRegex(ValueError, 'Invalid compiler frontend: dev'):
                        static_site.validate_editor_catalog([stable, dict(dev, files=files)])

    def test_wasi_per_nim_version(self):
        compilers = self.site / 'compilers'
        entries = json.loads((compilers / 'index.json').read_bytes())
        stable = next(e for e in entries if e['engine'] == 'Nim' and 'revision' not in e)
        for issue in ('omitted', 'folder', 'local', 'layer', 'extra'):
            with self.subTest(issue=issue):
                devel = copy.deepcopy(stable)
                devel.update(id='devel', revision='a' * 40)
                files = devel['files']
                if issue == 'omitted':
                    del files['wasi.js']
                elif issue == 'folder':
                    files['clang.wasm.gz']['folder'] = stable['id']
                elif issue == 'local':
                    del files['sysroot.gz']['folder']
                elif issue == 'layer':
                    files['wasi_main.c']['layer'] = 'core'
                else:
                    files['extra.js'] = files['wasi.js']
                with self.assertRaisesRegex(ValueError, 'Invalid WASI manifest: devel'):
                    static_site.catalog_paths(compilers, [stable, devel])

    def test_linux_layers_per_nim_version(self):
        compilers = self.site / 'compilers'
        original = (compilers / 'index.json').read_bytes()
        for issue in ('omitted', 'incomplete', 'extra', 'unassigned', 'misplaced', 'folder', 'nimony'):
            with self.subTest(issue=issue):
                entries = json.loads(original)
                nim = [entry for entry in entries if entry['engine'] == 'Nim']
                first = nim[0]['linux']
                if issue == 'omitted':
                    del nim[-1]['linux']
                elif issue == 'incomplete':
                    del first['linux.js.gz']
                elif issue == 'extra':
                    first['unexpected.gz'] = first['kernel.gz']
                elif issue == 'unassigned':
                    del first['audio.tar.gz']['layer']
                elif issue == 'misplaced':
                    nim[-1]['linux']['smp.gz']['layer'] = 'display'
                elif issue == 'folder':
                    first['kernel.gz']['folder'] = 'wasi'
                else:
                    entries.append(dict(nimony_entry(), linux=first))
                with self.assertRaisesRegex(ValueError, 'Linux'):
                    static_site.catalog_paths(compilers, entries)

    def test_vite_destinations(self):
        elsewhere = 'https://other.example.org/artifacts/sha256/'
        with self.assertRaisesRegex(ValueError, 'NIMPLAY_ARTIFACT_BASE'):
            static_site.split(self.site, self.output, elsewhere, SOURCES)
        for chunk in ('index', 'format-worker'):
            with self.subTest(chunk=chunk):
                (path,) = self.site.glob(f'assets/{chunk}-*.js')
                original = path.read_bytes()
                self.assertIn(ARTIFACTS.encode(), original)
                path.unlink()  # Detach the fixture hard link before simulating a single-host bundle.
                path.write_bytes(original.replace(ARTIFACTS.encode(), b''))
                with self.assertRaisesRegex(ValueError, 'NIMPLAY_ARTIFACT_BASE'):
                    static_site.split(self.site, self.output, ARTIFACTS, SOURCES)
                self.assertFalse((self.output / 'pages-site').exists())
                path.write_bytes(original)

    def test_vite_wabt(self):
        (path,) = self.site.glob('assets/index-*.js')
        original = path.read_text()
        path.unlink()
        data = (self.site / 'compilers/wabt/wabt.js').read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        # Change only one digest at a time. Vite also inlines the hash in the remote URL.
        for field, changed in [
            ('size', original.replace(f'size:{len(data)}', 'size:1')),
            ('first hash', original.replace(digest, '0' * 64, 1)),
            ('last hash', ('0' * 64).join(original.rsplit(digest, 1))),
        ]:
            with self.subTest(field=field):
                self.assertNotEqual(original, changed)
                path.write_text(changed)
                with self.assertRaisesRegex(ValueError, 'WABT'):
                    static_site.split(self.site, self.output, ARTIFACTS, SOURCES)
                self.assertFalse((self.output / 'pages-site').exists())


if __name__ == '__main__':
    unittest.main()
