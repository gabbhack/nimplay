"""Recover the upgrade test's files when the previous Actions artifact has expired."""

import base64
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path


def download(url):
    curl = ['curl', '-fsS', '--proto', '=https', '--retry', '3', '--max-time', '90']
    return subprocess.check_output([*curl, '--max-filesize', '25M', '--', url])


def restore(base, dest):
    base = base.rstrip('/') + '/'
    dest.mkdir(parents=True)

    def save(name, digest):
        if not re.fullmatch(r'[\w-][\w.-]*(?:/[\w-][\w.-]*)*', name):
            raise SystemExit(f'Invalid previous site path: {name}')
        data = download(base + name)
        if hashlib.sha256(data).hexdigest() != digest:
            raise SystemExit(f'Unexpected checksum for previous site file: {name}')
        path = dest / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as out:
            out.write(data)

    worker = download(base + 'sw.js')
    header, script = worker.split(b'\n', 1)
    if header != f'const revision = "{hashlib.sha256(script).hexdigest()}";'.encode():
        raise SystemExit('Unexpected previous service worker revision')
    (dest / 'sw.js').write_bytes(worker)
    # Read the embedded JSON without executing the downloaded worker.
    shell, _ = json.JSONDecoder().raw_decode(script.decode().removeprefix('const files = '))
    if not {'index.html', 'compilers/index.json'} <= shell.keys():
        raise SystemExit('Incomplete previous offline shell')
    for name, integrity in shell.items():
        save(name, base64.b64decode(integrity.removeprefix('sha256-'), validate=True).hex())
    catalog = json.loads((dest / 'compilers/index.json').read_bytes())
    nim = next((entry for entry in catalog if entry['id'] == '2.4.4'), None)
    if not nim:
        raise SystemExit('The previous site must contain Nim 2.4.4 for the upgrade check')
    for name, info in nim['files'].items():
        save(f'compilers/{info.get("folder", nim["id"])}/{name}', info['sha256'])


if __name__ == '__main__':
    restore(os.environ.get('NIMPLAY_PREVIOUS_SITE_URL') or 'https://nimplay.eu.org/', Path('build/previous'))
