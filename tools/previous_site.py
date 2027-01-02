"""Restore the last deployed site for upgrade tests, falling back to its published files."""

import base64
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

from common import artifact_path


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
        path = (
            artifact_path(name, info['sha256'])
            if nim.get('artifacts') == 'sha256'
            else f'compilers/{info.get("folder", nim["id"])}/{name}'
        )
        save(path, info['sha256'])


def restore_previous_site(dest):
    def gh(*args):
        return subprocess.check_output(['gh', 'run', *args], text=True).strip()

    try:
        runs = gh(
            'list',
            '--workflow=build.yml',
            '--branch=master',
            '--status=success',
            '--limit=30',
            '--json=databaseId,event',
            '--jq',
            '.[] | select(.event != "pull_request") | .databaseId',
        )
        # A successful SDK build also has a site artifact, but skips deploy.
        deployed = 'any(.jobs[]; .name == "deploy" and .conclusion == "success")'
        for run in runs.split():
            if gh('view', run, '--json', 'jobs', '--jq', deployed) == 'true':
                staging = dest.with_name('previous-artifact')
                gh('download', run, '--name', 'site', '--dir', staging)
                staging.rename(dest)
                return
    except subprocess.CalledProcessError as error:
        # An unknown deploy status makes older runs unreliable as an upgrade baseline.
        print(f'::warning::gh run {error.cmd[2]} failed. Restoring published files.')
    restore(os.environ.get('NIMPLAY_PREVIOUS_SITE_URL') or 'https://nimplay.eu.org/', dest)


if __name__ == '__main__':
    restore_previous_site(Path('build/previous'))
