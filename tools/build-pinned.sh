#!/usr/bin/env bash
# Run the CI shard at a fixed absolute path, independent of the host checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
# Emscripten 4.0.22, Linux x86-64.
image=docker.io/emscripten/emsdk@sha256:3bebde9a0f292d2d7b2e7791779abbb2cacf901d5c1b06b9a79bff34132b33ac
# Nim runs git log at compile time. Keep the playground's .git outside the image.
mkdir -p build public/compilers
exec docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -e HOME=/tmp -e TZ=UTC -e LC_ALL=C.UTF-8 -e NIM_PART -e NIM_DEVEL_REVISION \
  -v "$PWD/tools:/work/tools:ro" -v "$PWD/src:/work/src:ro" -v "$PWD/nim.cfg:/work/nim.cfg:ro" \
  -v "$PWD/build:/work/build" -v "$PWD/public/compilers:/work/public/compilers" \
  -w /work "$image" tools/build-series.sh "$@" --no-index
