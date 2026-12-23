"""Build the standalone formatter with the official Nim distribution."""
import json
from pathlib import Path
import shutil

from build import PACKAGES, compile_wasm, metadata, nim_info
from common import ROOT


if __name__ == '__main__':
    version, lib = nim_info()
    nim = Path(lib).parent
    if not (nim / 'nimpretty/nimpretty.nim').is_file():
        raise SystemExit('Install the official Nim distribution with nimpretty sources.')
    folder = PACKAGES / 'nimpretty'
    compile_wasm(ROOT / 'src/webpretty.nim', folder / 'nimpretty.js')
    shutil.copy(nim / 'copying.txt', folder)
    shutil.copy(nim / 'dist/nimony/license.txt', folder / 'LICENSE-nimony')
    emcc = Path(shutil.which('emcc')).resolve().parent
    shutil.copy(emcc / 'LICENSE', folder / 'LICENSE-emscripten')
    shutil.copy(emcc / 'system/lib/libc/musl/COPYRIGHT', folder / 'LICENSE-musl')
    files = metadata(folder, ['nimpretty.js', 'nimpretty.wasm'])
    (folder / 'manifest.json').write_text(json.dumps({'version': version, 'files': files}, indent=2) + '\n')
