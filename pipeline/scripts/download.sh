#!/usr/bin/env bash
# download.sh <region> [--incremental] [--force]
#
# Fetch a new source PBF into source/<region>-<osm timestamp>.osm.pbf, verify it,
# and repoint source/<region>-latest.osm.pbf at it. Prints the new PBF path on stdout.
#
#   default        Full download from Geofabrik, checked against Geofabrik's .md5.
#   --incremental  Apply Geofabrik daily diffs to the current latest PBF with
#                  pyosmium-up-to-date. Downloads only the changes. No upstream md5
#                  exists for the result, so it is verified structurally only.
#   --force        Accept the download even if it is identical to the current latest.
#
# Exit codes: 0 new source, 3 unchanged (nothing to do), other = failure.
source "$(dirname "$0")/lib.sh"
STEP=download

region="${1:-}"; shift || true
incremental=false force=false
for arg in "$@"; do
  case "$arg" in
    --incremental) incremental=true ;;
    --force) force=true ;;
    *) die "unknown option $arg" ;;
  esac
done
load_region "$region"

tmp_pbf="$SOURCE_DIR/.download.$$.osm.pbf"
tmp_md5="$SOURCE_DIR/.download.$$.md5"
pyo_log="$SOURCE_DIR/.pyosmium.$$.log"
cleanup() { rm -f "$tmp_pbf" "$tmp_pbf.bbox" "$tmp_md5" "$pyo_log"; }
trap cleanup EXIT

if [[ "$incremental" == true ]]; then
  [[ -e "$LATEST_PBF" ]] || die "--incremental needs an existing $LATEST_PBF; run a full download first"
  pbf_bbox "$(readlink -f "$LATEST_PBF")" > "$tmp_pbf.bbox" || die "current source has no bbox"
  log "applying diffs from $UPDATES_URL to $(basename "$(readlink -f "$LATEST_PBF")")"
  # pyosmium-up-to-date exit codes are ambiguous: 0 is "applied" or "already up to
  # date" (no output written), 1 is partial, and 3 is "no new updates" or a server
  # error. So decide from whether an output file exists, plus the tool's log.
  set +e
  pyosmium-up-to-date -v --server "$UPDATES_URL" --size 1024 -o "$tmp_pbf" \
    "$(readlink -f "$LATEST_PBF")" 2>"$pyo_log"
  rc=$?
  set -e
  sed 's/^/  pyosmium: /' "$pyo_log" >&2
  if [[ -s "$tmp_pbf" ]] && (( rc == 0 || rc == 1 )); then
    (( rc == 1 )) && log "applied a partial batch of diffs; the next run continues"
  elif (( rc == 0 )) || { (( rc == 3 )) && grep -q 'No new updates' "$pyo_log"; }; then
    log "no new diffs available"
    [[ "$force" == true ]] || exit 3
    cp "$(readlink -f "$LATEST_PBF")" "$tmp_pbf"
  else
    die "pyosmium-up-to-date failed (exit $rc)"
  fi
  "$SCRIPTS_DIR/verify.sh" "$region" "$tmp_pbf" >/dev/null
else
  log "downloading $PBF_URL"
  curl -fL --retry 5 --retry-delay 10 --connect-timeout 30 -sS -o "$tmp_pbf" "$PBF_URL"
  curl -fL --retry 5 --retry-delay 10 -sS -o "$tmp_md5" "$MD5_URL"
  log "downloaded $(file_size "$tmp_pbf") bytes"
  "$SCRIPTS_DIR/verify.sh" "$region" "$tmp_pbf" "$tmp_md5" >/dev/null
fi

new_md5="$(file_md5 "$tmp_pbf")"
if [[ -e "$LATEST_PBF" && "$force" != true ]]; then
  if [[ "$(file_md5 "$(readlink -f "$LATEST_PBF")")" == "$new_md5" ]]; then
    log "source unchanged (md5 $new_md5)"
    exit 3
  fi
fi

# Name the file after the OSM replication timestamp, e.g. cambodia-20261207T212135Z.osm.pbf
ts="$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$tmp_pbf")"
[[ -n "$ts" ]] || die "PBF has no replication timestamp"
stamp="$(date -u -d "$ts" +%Y%m%dT%H%M%SZ)"
final="$SOURCE_DIR/$REGION-$stamp.osm.pbf"
if [[ -e "$final" && "$(file_md5 "$final")" != "$new_md5" ]]; then
  final="$SOURCE_DIR/$REGION-$stamp-$$.osm.pbf"
fi
mv -f "$tmp_pbf" "$final"
# The header keeps its own bbox after a full download; only diff output needs the sidecar.
if [[ -s "$tmp_pbf.bbox" ]] && ! osmium fileinfo -j "$final" | jq -e '.header.boxes[0]' >/dev/null; then
  mv -f "$tmp_pbf.bbox" "$final.bbox"
fi
echo "$new_md5  $(basename "$final")" > "$final.md5"
ln -sfn "$(basename "$final")" "$SOURCE_DIR/.latest.$$" && mv -Tf "$SOURCE_DIR/.latest.$$" "$LATEST_PBF"
log "new source $(basename "$final") (osm timestamp $ts)"
echo "$final"
