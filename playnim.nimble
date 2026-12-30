version = "0.2.0"
author = "Gabben"
description = "Run and compare Nim and Nimony in a browser"
license = "MIT"
srcDir = "src"

requires "nim >= 1.6.0"

task wasm, "Build the current Nim compiler and shared WASI toolchain for the browser":
  exec "python3 tools/build.py nim"

task nimony, "Cross-compile the pinned Nimony toolchains for the browser":
  exec "python3 tools/build.py nimony"

task frontend, "Build the local catalog and static playground in dist":
  exec "python3 tools/build.py index"
  exec "npm run build"
