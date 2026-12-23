#!/usr/bin/env bash
# Build one Linux x64 CI shard. tools/nim.sha256 is the release list.
set -euo pipefail
cd "$(dirname "$0")/.."
series=${1:?Specify a Nim series (e.g. 2.4) or nimony}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
built=false
while read -r sha archive; do
  version=${archive#nim-}
  version=${version%-linux_x64.tar.xz}
  if [[ $series == nimony ]]; then
    [[ $version == 2.4.4 ]] || continue
    target=nimony
  else
    [[ ${version%.*} == "$series" ]] || continue
    target=nim
  fi
  echo "Building $target with Nim $version"
  curl -fsSL --retry 3 "https://nim-lang.org/download/$archive" -o "$work/$archive"
  echo "$sha  $work/$archive" | sha256sum --check
  tar -xJf "$work/$archive" -C "$work"
  PATH="$work/nim-$version/bin:$PATH" python3 tools/build.py "$target" "${@:2}"
  if [[ $series == 2.4 && $version == 2.4.4 ]]; then
    PATH="$work/nim-$version/bin:$PATH" python3 tools/formatter.py
  fi
  built=true
done < tools/nim.sha256
if [[ $built != true ]]; then echo "No releases for $series" >&2; exit 1; fi
