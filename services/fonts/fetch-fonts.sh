#!/bin/sh
# fetch-fonts.sh <dest-dir> [name-filter]
# Download the fonts in fonts.lock and verify their checksums. POSIX sh, for Alpine build stages.
set -eu
dest="$1"; filter="${2:-}"
lock="$(dirname "$0")/fonts.lock"
mkdir -p "$dest"
grep -v '^#' "$lock" | while read -r sha file url; do
  [ -n "$file" ] || continue
  case "$file" in *"$filter"*) ;; *) continue ;; esac
  curl -fsSL -o "$dest/$file" "$url"
  echo "$sha  $dest/$file" | sha256sum -c -
done
