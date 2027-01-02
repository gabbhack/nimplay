"""Publish the verified Linux archives before deploying the site that links to them."""

import json
import os
import subprocess
from pathlib import Path

from linux_notices import checksums, manifest, source_tag


def publish(folder, repo, commit):
    sums = folder / 'SHA256SUMS'
    files = sorted(path for path in folder.iterdir() if path != sums)
    digests = checksums(files)
    if not digests or not sums.is_file() or manifest(digests) != sums.read_bytes():
        raise SystemExit('Linux source artifact does not match SHA256SUMS')
    digests.update(checksums([sums]))
    tag = source_tag(folder)
    if subprocess.run(['gh', 'release', 'view', tag, '--repo', repo], stdout=subprocess.DEVNULL).returncode:
        subprocess.run(
            [
                'gh',
                'release',
                'create',
                tag,
                '--repo',
                repo,
                '--target',
                commit,
                '--latest=false',
                '--title',
                f'Linux sources ({digests["SHA256SUMS"][:12]})',
                '--notes',
                'Corresponding source for NimPlay Linux ARM64. Verify the downloads with SHA256SUMS.',
                sums,
                *files,
            ],
            check=True,
        )
    release = json.loads(subprocess.check_output(['gh', 'api', f'repos/{repo}/releases/tags/{tag}']))
    remote = {asset['name']: asset['digest'] for asset in release['assets']}
    if release['draft'] or remote != {name: 'sha256:' + value for name, value in digests.items()}:
        raise SystemExit(f'Incomplete or mismatched Linux source release: {tag}')


if __name__ == '__main__':
    publish(Path('linux-sources'), os.environ['GITHUB_REPOSITORY'], os.environ['GITHUB_SHA'])
