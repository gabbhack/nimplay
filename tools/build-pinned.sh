#!/usr/bin/env bash
# Run the CI shard at a fixed absolute path, independent of the host checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
# Emscripten 4.0.22, Linux x86-64.
image=docker.io/emscripten/emsdk@sha256:3bebde9a0f292d2d7b2e7791779abbb2cacf901d5c1b06b9a79bff34132b33ac
mkdir -p build public/compilers
if [[ ${1:-} == index ]]; then
  # Freeze the native ARM64 cross-compiler, linker and archive tools together.
  image=$(docker build --quiet --platform linux/amd64 - <<EOF
FROM $image
RUN printf 'deb https://snapshot.ubuntu.com/ubuntu/20261201T000000Z/ %s main universe\n' jammy jammy-updates > /etc/apt/sources.list && \
    apt-get -o Acquire::Retries=3 --error-on=any update && \
    apt-get -o Acquire::Retries=3 install -y --no-install-recommends libarchive-tools clang lld && \
    rm -rf /var/lib/apt/lists/*
EOF
  )
  mounts=(-v "$PWD/build:/work/build" -v "$PWD/node_modules:/work/node_modules:ro" -v "$PWD/web/src:/work/web/src:ro" -e GITHUB_REPOSITORY)
  set -- python3 tools/build.py index
else
  # Shards share only verified input archives and their distinct output packages.
  mounts=(--tmpfs /work/build:exec,mode=1777 -v "$PWD/build:/archives" -e NIM_ARCHIVES=/archives
    -e NIM_DISTRIBUTION=/work/build/nim-distribution -e NIM_PART -e NIM_DEVEL_REVISION)
  set -- tools/build-series.sh "$@" --no-index
fi
# Nim runs git log at compile time. Keep the playground's .git outside the image.
exec docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -e HOME=/tmp -e TZ=UTC -e LC_ALL=C.UTF-8 "${mounts[@]}" \
  -v "$PWD/tools:/work/tools:ro" -v "$PWD/src:/work/src:ro" -v "$PWD/nim.cfg:/work/nim.cfg:ro" \
  -v "$PWD/public/compilers:/work/public/compilers" -w /work "$image" "$@"
