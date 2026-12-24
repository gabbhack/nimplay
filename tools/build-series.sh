#!/usr/bin/env bash
# Build one Linux x64 CI shard. tools/nim.sha256 is the release list.
set -euo pipefail
cd "$(dirname "$0")/.."
series=${1:?Specify a Nim series (e.g. 2.4), devel, nimony or formatter}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

extract_source() {
  local repo=$1 revision=$2 dest=$3
  [[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid $repo commit: $revision" >&2; exit 1; }
  gh api "repos/nim-lang/$repo/tarball/$revision" | gzip -dc > "$work/source.tar"
  if [[ $(git get-tar-commit-id < "$work/source.tar") != "$revision" ]]; then
    echo "Unexpected $repo archive revision" >&2
    exit 1
  fi
  mkdir -p "$dest"
  tar -xf "$work/source.tar" --strip-components=1 -C "$dest"
}

built=false
while read -r sha archive; do
  version=${archive#nim-}
  version=${version%-linux_x64.tar.xz}
  if [[ $series == nimony || $series == devel || $series == formatter ]]; then
    [[ $version == 2.4.4 ]] || continue
    target=$series
  else
    [[ ${version%.*} == "$series" ]] || continue
    target=nim
  fi
  echo "Building $target with Nim $version"
  curl -fsSL --retry 3 "https://nim-lang.org/download/$archive" -o "$work/$archive"
  echo "$sha  $work/$archive" | sha256sum --check
  tar -xJf "$work/$archive" -C "$work"
  if [[ $series == devel ]]; then
    revision=${NIM_DEVEL_REVISION:-$(gh api repos/nim-lang/Nim/commits/devel --jq .sha)}
    src="$work/devel"
    extract_source Nim "$revision" "$src"
    # Use the compiler's own dependency pins, independent of the Nimony pane.
    for name in Checksums Nimony; do
      pin=$(sed -nE "s/^[[:space:]]*${name}StableCommit[[:space:]]*=[[:space:]]*\"([0-9a-f]{40})\".*/\1/p" "$src/koch.nim")
      extract_source "${name,,}" "$pin" "$src/dist/${name,,}"
    done
    unset GH_TOKEN GITHUB_TOKEN
    "$work/nim-$version/bin/nim" c --lib:"$src/lib" --skipUserCfg --skipParentCfg --noNimblePath \
      --hints:off -d:release -d:gitHash="$revision" --opt:none --parallelBuild:2 --nimcache:"$work/native" \
      --out:"$src/bin/nim" "$src/compiler/nim.nim"
    PATH="$src/bin:$PATH" python3 tools/build.py nim "${@:2}" --revision "$revision"
    exit 0
  fi
  if [[ $series == formatter ]]; then
    PATH="$work/nim-$version/bin:$PATH" python3 tools/formatter.py
  else
    PATH="$work/nim-$version/bin:$PATH" python3 tools/build.py "$target" "${@:2}"
  fi
  built=true
done < tools/nim.sha256
if [[ $built != true ]]; then echo "No releases for $series" >&2; exit 1; fi
