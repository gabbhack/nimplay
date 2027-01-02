#!/usr/bin/env bash
# Build one Linux x64 CI shard. tools/nim.sha256 is the release list.
set -euo pipefail
cd "$(dirname "$0")/.."
series=${1:?Specify a Nim series (e.g. 2.4), devel, nimony or formatter}
if [[ ${2:-} != --list ]]; then
  archives=${NIM_ARCHIVES:-$PWD/build}
  mkdir -p "$archives"
  staging=$(mktemp -d "$archives/nim-distribution.XXXXXXXX")
  trap 'rm -rf "$staging"' EXIT
  # The pinned container supplies a private fixed path embedded in the Wasm.
  work=${NIM_DISTRIBUTION:-$staging}
  mkdir -p "$work"
fi

extract_source() {
  local repo=$1 revision=$2 dest=$3
  [[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid $repo commit: $revision" >&2; exit 1; }
  curl -fsSL --retry 3 "https://codeload.github.com/nim-lang/$repo/tar.gz/$revision" | gzip -dc > "$work/source.tar"
  if [[ $(git get-tar-commit-id < "$work/source.tar") != "$revision" ]]; then
    echo "Unexpected $repo archive revision" >&2
    exit 1
  fi
  mkdir -p "$dest"
  tar -xf "$work/source.tar" --strip-components=1 -C "$dest"
}

built=false
part=0
while read -r sha release; do
  archive=${release##*/}
  version=${archive#nim-}
  version=${version%-linux_x64.tar.xz}
  if [[ $series == nimony || $series == devel || $series == formatter ]]; then
    [[ $version == 2.4.4 ]] || continue
    target=$series
  else
    [[ ${version%.*} == "$series" ]] || continue
    part=$((part % 3 + 1))
    [[ -z ${NIM_PART:-} || $part == "$NIM_PART" ]] || continue
    target=nim
  fi
  built=true
  if [[ ${2:-} == --list ]]; then
    echo "$sha  $release"
    continue
  fi
  echo "Building $target with Nim $version"
  if [[ ! -f $archives/$archive ]] || ! echo "$sha  $archives/$archive" | sha256sum --check --status; then
    curl -fsSL --retry 2 "https://github.com/nim-lang/nightlies/releases/download/$release" -o "$staging/$archive" ||
      curl -fsSL --retry 3 --retry-all-errors "https://nim-lang.org/download/$archive" -o "$staging/$archive"
    echo "$sha  $staging/$archive" | sha256sum --check
    mv "$staging/$archive" "$archives/$archive"
  fi
  SOURCE_DATE_EPOCH=$(date -u -d "${release:0:10}" +%s)
  export SOURCE_DATE_EPOCH
  tar -xJf "$archives/$archive" -C "$work"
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
done < tools/nim.sha256
if [[ $built != true ]]; then echo "No releases for $series" >&2; exit 1; fi
