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
    expected = {name: 'sha256:' + value for name, value in digests.items()}
    error = f'Incomplete or mismatched Linux source release: {tag}'

    def assets(ref, *, draft):
        release = json.loads(subprocess.check_output(['gh', 'api', f'repos/{repo}/releases/{ref}']))
        if release['draft'] != draft or release['tag_name'] != tag:
            raise SystemExit(error)
        return {asset['name']: asset for asset in release['assets']}

    def verify(remote):
        if remote.keys() != expected.keys() or any(
            asset['state'] != 'uploaded' or asset['digest'] != expected[name]
            for name, asset in remote.items()
        ):
            raise SystemExit(error)

    view = subprocess.run(
        ['gh', 'release', 'view', tag, '--repo', repo, '--json', 'isDraft,databaseId'],
        stdout=subprocess.PIPE,
    )
    if view.returncode:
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
    elif (release := json.loads(view.stdout))['isDraft']:
        # A cancelled create can leave an empty or partially uploaded draft.
        ref = release['databaseId']
        remote = assets(ref, draft=True)
        if remote.keys() - expected.keys():
            raise SystemExit(error)
        partial = {name for name, asset in remote.items() if asset['state'] == 'starter'}
        missing = [folder / name for name in expected if name not in remote or name in partial]
        if missing:
            flags = ['--clobber'] if partial else []
            subprocess.run(['gh', 'release', 'upload', tag, '--repo', repo, *flags, *missing], check=True)
            remote = assets(ref, draft=True)
        verify(remote)
        subprocess.run(
            ['gh', 'release', 'edit', tag, '--repo', repo, '--draft=false', '--latest=false'], check=True
        )
    verify(assets(f'tags/{tag}', draft=False))


if __name__ == '__main__':
    publish(Path('linux-sources'), os.environ['GITHUB_REPOSITORY'], os.environ['GITHUB_SHA'])
