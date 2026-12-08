#!/usr/bin/env bash
# update.sh <region> <mode> [options]
#
# Full dataset cycle under a per-region lock:
#   source → verify → build into datasets/<version>.tmp → validate → publish → prune
#
# Modes:
#   initial-import   First run: full download (even if a source exists), build, publish.
#   update           Download new data (full, or --incremental via Geofabrik diffs).
#                    Stops with "UNCHANGED" if the source didn't change, unless --force.
#   regenerate       Rebuild a new version from the current latest source; no download.
#                    Use after a style, schema or tool upgrade.
#
# The last stdout line is a machine-readable result for the host wrapper:
#   PUBLISHED <version>  |  UNCHANGED
# The live dataset is never modified; a failed run leaves the staging dir for inspection.
source "$(dirname "$0")/lib.sh"
STEP=update

region="${1:-}"; mode="${2:-update}"; shift 2 || true
load_region "$region"
acquire_lock

dl_args=()
for arg in "$@"; do
  case "$arg" in
    --incremental|--force) dl_args+=("$arg") ;;
    *) die "unknown option $arg" ;;
  esac
done

case "$mode" in
  initial-import)
    pbf="$("$SCRIPTS_DIR/download.sh" "$REGION" --force)" ;;
  update)
    set +e
    pbf="$("$SCRIPTS_DIR/download.sh" "$REGION" "${dl_args[@]}")"
    rc=$?
    set -e
    if (( rc == 3 )); then log "source unchanged; nothing to publish"; echo UNCHANGED; exit 0; fi
    (( rc == 0 )) || die "download failed (exit $rc)" ;;
  regenerate)
    [[ -e "$LATEST_PBF" ]] || die "no source PBF yet; run initial-import first"
    pbf="$(readlink -f "$LATEST_PBF")"
    "$SCRIPTS_DIR/verify.sh" "$REGION" "$pbf" "$pbf.md5" >/dev/null ;;
  *) die "unknown mode '$mode' (initial-import | update | regenerate)" ;;
esac

osm_ts="$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$pbf")"
version="$(next_version_name "$(date -u -d "$osm_ts" +%Y-%m-%d)")"
staging="$DATASETS_DIR/$version.tmp"
log "building version $version from $(basename "$pbf")"
mkdir -p "$staging"

"$SCRIPTS_DIR/build-tiles.sh" "$REGION" "$pbf" "$staging"
"$SCRIPTS_DIR/build-routing.sh" "$REGION" "$pbf" "$staging"
"$SCRIPTS_DIR/validate.sh" "$REGION" "$staging"
published="$("$SCRIPTS_DIR/publish.sh" "$REGION" "$staging")"
"$SCRIPTS_DIR/prune.sh" "$REGION"
echo "PUBLISHED $published"
