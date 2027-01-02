"""Assemble the static site and hash its final offline files."""

import base64
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

from common import ROOT


def offline(site):
    paths = [
        'index.html',
        'manifest.webmanifest',
        'compilers/index.json',
        'compilers/fflate.js',
        'compilers/wabt/wabt.js',
    ]
    for folder in ('assets', 'codemirror'):
        paths.extend(
            path.relative_to(site).as_posix() for path in (site / folder).rglob('*') if path.is_file()
        )
    files = {}
    for path in sorted(paths):
        digest = hashlib.sha256((site / path).read_bytes()).digest()
        files[path] = 'sha256-' + base64.b64encode(digest).decode()
    script = f'const files = {json.dumps(files, indent=2)};\n' + (ROOT / 'src/offline.js').read_text()
    revision = hashlib.sha256(script.encode()).hexdigest()
    (site / 'sw.js').write_text(f'const revision = "{revision}";\n' + script)


def build():
    public = ROOT / 'public'
    dest = ROOT / 'dist'
    linux = public / 'compilers/linux'
    page = linux / 'index.html'
    if page.is_file() and 'href="sources/' in page.read_text():
        raise SystemExit(
            'Linux notices still link to local archives. Run python3 tools/build.py index first.'
        )

    def exclude_archives(folder, _names):
        return ['sources'] if Path(folder) == linux else []

    for name in ('compilers', 'codemirror'):
        shutil.copytree(public / name, dest / name, dirs_exist_ok=True, ignore=exclude_archives)
    shutil.copy(ROOT / 'LICENSE', dest)
    with (dest / 'THIRD-PARTY-NOTICES.md').open('a', encoding='utf-8') as notices:
        notices.write('\n\n## Nim 2.4.4 standard library (share dictionary)\n\n')
        notices.write((ROOT / 'web/share-v1.LICENSE.txt').read_text(encoding='utf-8'))
    (dest / 'assets').mkdir(exist_ok=True)
    for name in ('_redirects', 'manifest.webmanifest', 'assets/logo.svg', 'assets/logo_bw.png'):
        shutil.copy(public / name, dest / name)
    for name in (
        'codemirror/lib/codemirror.js',
        'codemirror/mode/nim/nim.js',
        'codemirror/lib/codemirror.css',
        'compilers/fflate.js',
    ):
        path = dest / name
        source = path.read_bytes()
        header = b''.join(source.splitlines(keepends=True)[:2]) if name.endswith('/codemirror.js') else b''
        # Stdin keeps CodeMirror's top-level `this` out of the project's ES module scope.
        output = subprocess.check_output(
            [ROOT / 'node_modules/.bin/esbuild', '--minify', f'--loader={path.suffix[1:]}'],
            input=source,
        )
        path.write_bytes(header + output)
    offline(dest)
