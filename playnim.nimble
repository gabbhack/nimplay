version = "0.2.0"
author = "Gabben"
description = "Run and compare Nim and Nimony in a browser"
license = "MIT"
srcDir = "src"

requires "nim >= 1.6.0"

task wasm, "Build a browser VM for the current Nim compiler":
  exec "python3 tools/build.py nim"

task nimony, "Cross-compile the pinned Nimony toolchain for the browser":
  exec "python3 tools/build.py nimony"

task frontend, "Regenerate the catalog of locally built compilers":
  exec "python3 tools/build.py index"
