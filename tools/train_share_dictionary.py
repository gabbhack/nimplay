"""Reproduce the frozen #c=1 dictionary. Never retrain a published version in place."""

import base64
import json
import random
from pathlib import Path

from compression import zstd


def main():
    root = Path(__file__).resolve().parents[1]
    library = root / 'public/compilers/2.4.4'
    data = (library / 'nim.data').read_bytes()
    chunks = []
    for name, start, end in json.loads((library / 'stdlib.json').read_bytes()):
        if name.endswith('.nim'):
            text = data[start:end].decode()
            chunks.extend(text[i : i + 768] for i in range(0, len(text) - 95, 768))
    random.Random(826).shuffle(chunks)
    # Typical binary headers for Nim 2.4.4 alone or paired with Nimony 0.6.5.
    headers = bytes([1, 64, 2, 4, 4]), bytes([2, 64, 2, 4, 4, 192, 0, 6, 5])
    samples = [headers[i % 2] + chunk.encode() for i, chunk in enumerate(chunks)]
    dictionary = zstd.train_dict(samples, 32768).dict_content
    print(json.dumps(base64.b64encode(dictionary).decode()))


if __name__ == '__main__':
    main()
