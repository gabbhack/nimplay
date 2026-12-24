"""Build helpers shared by the two browser toolchains."""

import gzip
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / 'build'


def fetch(url, path, digest):
    if not path.exists():
        subprocess.run(['curl', '-fsSL', '--retry', '3', url, '-o', path], check=True)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        path.unlink()
        raise SystemExit(f'Unexpected checksum for {url}')


def pack(files, dest):
    # A size table followed by the raw files. Keep binary data intact.
    sizes = {name: len(data) for name, data in files.items()}
    data = json.dumps(sizes).encode() + b'\n' + b''.join(files.values())
    dest.write_bytes(gzip.compress(data, mtime=0))
