#!/usr/bin/env bash
# Shared helpers for the map pipeline. Source this file; don't execute it.
set -Eeuo pipefail

PIPELINE_HOME="${PIPELINE_HOME:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
SCRIPTS_DIR="$PIPELINE_HOME/scripts"
REGIONS_DIR="${REGIONS_DIR:-$PIPELINE_HOME/regions}"
MAP_DATA="${MAP_DATA:-/map-data}"
PLANETILER_JAR="${PLANETILER_JAR:-/opt/planetiler/planetiler.jar}"

log() { printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${STEP:-pipeline}" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

# load_region <region>: read regions/<region>.env and derive the directory layout.
load_region() {
  local region="${1:-}"
  [[ -n "$region" ]] || die "region argument is required (e.g. cambodia)"
  [[ "$region" =~ ^[a-z0-9-]+$ ]] || die "invalid region name: $region"
  local file="$REGIONS_DIR/$region.env"
  [[ -f "$file" ]] || die "unknown region '$region' (no $file)"
  set -a
  # shellcheck disable=SC1090
  source "$file"
  set +a
  [[ "${REGION:-}" == "$region" ]] || die "$file sets REGION='${REGION:-}', expected '$region'"

  REGION_DIR="$MAP_DATA/$REGION"
  SOURCE_DIR="$REGION_DIR/source"
  DATASETS_DIR="$REGION_DIR/datasets"
  ACTIVE_LINK="$REGION_DIR/active"
  BACKUPS_DIR="$REGION_DIR/backups"
  HISTORY_LOG="$REGION_DIR/history.log"
  SHARED_DIR="$MAP_DATA/shared"
  LATEST_PBF="$SOURCE_DIR/$REGION-latest.osm.pbf"
  mkdir -p "$SOURCE_DIR" "$DATASETS_DIR" "$BACKUPS_DIR" "$SHARED_DIR"
  export REGION_DIR SOURCE_DIR DATASETS_DIR ACTIVE_LINK BACKUPS_DIR HISTORY_LOG SHARED_DIR LATEST_PBF
}

# Prints the active version name, or nothing if no version is active.
active_version() {
  [[ -L "$ACTIVE_LINK" ]] || return 0
  basename "$(readlink "$ACTIVE_LINK")"
}

# Prints published versions (dirs with a manifest), oldest first.
# Names start with YYYY-MM-DD, with -N appended for later builds of the same date.
list_versions() {
  local d
  for d in "$DATASETS_DIR"/*/; do
    [[ -d "$d" ]] || continue
    d="${d%/}"
    [[ "$d" == *.tmp ]] && continue
    [[ -f "$d/manifest.json" ]] || continue
    basename "$d"
  done | sort -V
}

# Prints the version just before the given one (in list_versions order), or nothing.
version_before() {
  local target="$1" prev="" v
  while read -r v; do
    [[ "$v" == "$target" ]] && { [[ -n "$prev" ]] && echo "$prev"; return 0; }
    prev="$v"
  done < <(list_versions)
}

# Prints a new version name for a YYYY-MM-DD date: <date>, then <date>-2, <date>-3, ...
# It sorts after every version of that date ever used, including pruned ones (from the history
# log), so a name is never reused: caches keyed by version and "previous version" stay correct.
next_version_name() {
  local date="$1" max=0 name n
  while read -r name; do
    [[ "$name" == "$date" ]] && n=1 || n="${name#"$date"-}"
    [[ "$n" =~ ^[0-9]+$ ]] && (( n > max )) && max=$n
  done < <( { ls -1 "$DATASETS_DIR" 2>/dev/null | sed 's/\.tmp$//'
              cut -f3 "$HISTORY_LOG" 2>/dev/null; } | grep -E "^$date(-[0-9]+)?$" )
  (( max == 0 )) && echo "$date" || echo "$date-$((max + 1))"
}

# Atomically point the `active` symlink at datasets/<version>.
# The link is relative, so it resolves both inside containers and on the host.
switch_active() {
  local version="$1"
  [[ -f "$DATASETS_DIR/$version/manifest.json" ]] || die "version $version has no manifest"
  local tmp_link="$REGION_DIR/.active.$$"
  ln -sfn "datasets/$version" "$tmp_link"
  mv -Tf "$tmp_link" "$ACTIVE_LINK"
}

record_history() { # <action> <version> [previous]
  printf '%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "${3:--}" >> "$HISTORY_LOG"
}

# Take an exclusive per-region lock for the rest of the calling process.
acquire_lock() {
  exec 9>"$REGION_DIR/.lock"
  flock -n 9 || die "another pipeline run holds the lock for $REGION"
}

# pbf_bbox <pbf>: print "minlon,minlat,maxlon,maxlat" from the PBF header, or from a
# <pbf>.bbox sidecar. pyosmium-up-to-date output has no header bbox, so download.sh carries
# the extract's original bbox forward in a sidecar. The data bbox is NOT a usable fallback:
# complete ways and relations pull in nodes far outside the extract polygon.
pbf_bbox() {
  local b
  b="$(osmium fileinfo -j "$1" | jq -r '.header.boxes[0] // empty | map(tostring) | join(",")')"
  [[ -n "$b" ]] || { [[ -s "$1.bbox" ]] && b="$(<"$1.bbox")"; }
  [[ -n "$b" ]] || return 1
  echo "$b"
}

file_md5() { md5sum "$1" | awk '{print $1}'; }
file_size() { stat -c %s "$1"; }
