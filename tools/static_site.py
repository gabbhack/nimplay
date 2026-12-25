"""Assemble the static site and hash its final offline files."""

import base64
import hashlib
import json
import shutil
import subprocess

from common import ROOT


def offline(site):
    paths = [
        'index.html',
        'manifest.webmanifest',
        'compilers/index.json',
        'compilers/fflate.js',
        'compilers/wabt/wabt.js',
    ]
    for folder in ('assets', 'codemirror', '_astro'):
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
    for name in ('compilers', 'codemirror'):
        shutil.copytree(public / name, dest / name, dirs_exist_ok=True)
    shutil.copy(ROOT / 'LICENSE', dest)
    (dest / 'assets').mkdir(exist_ok=True)
    for name in ('CNAME', 'manifest.webmanifest', 'assets/logo.svg', 'assets/logo_bw.png'):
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
