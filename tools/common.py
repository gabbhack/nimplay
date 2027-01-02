"""Build helpers shared by the two browser toolchains."""

import hashlib
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'build'


def artifact_path(name, digest):
    if not re.fullmatch(r'[\w-][\w.-]*', name) or not re.fullmatch('[a-f0-9]{64}', digest):
        raise SystemExit(f'Invalid compiler artifact: {digest}/{name}')
    return f'artifacts/sha256/{digest}/{name}'


def verify_component(path, info):
    data = path.read_bytes()
    if len(data) != info['size'] or hashlib.sha256(data).hexdigest() != info['sha256']:
        raise SystemExit(f'Unexpected compiler component: {path}')


def fetch(url, path, digest):
    if not path.exists():
        subprocess.run(['curl', '-fsSL', '--retry', '3', url, '-o', path], check=True)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        path.unlink()
        raise SystemExit(f'Unexpected checksum for {url}')


def pack(files):
    # A size table followed by the raw files. Keep binary data intact.
    sizes = {name: len(data) for name, data in files.items()}
    return json.dumps(sizes).encode() + b'\n' + b''.join(files.values())
