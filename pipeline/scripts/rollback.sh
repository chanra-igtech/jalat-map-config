#!/usr/bin/env bash
# rollback.sh <region> [version]
#
# Repoint `active` at an earlier published version: by default the one just before
# the current active version, or the version named. No data is deleted.
# Prints the new active version on stdout. The host wrapper then reloads services.
source "$(dirname "$0")/lib.sh"
STEP=rollback

region="${1:-}"; target="${2:-}"
load_region "$region"
acquire_lock

current="$(active_version)"
[[ -n "$current" ]] || die "no active version to roll back from"

if [[ -z "$target" ]]; then
  target="$(version_before "$current")"
  [[ -n "$target" ]] || die "no version older than $current is available"
fi
[[ "$target" != "$current" ]] || die "$target is already active"
[[ -f "$DATASETS_DIR/$target/manifest.json" ]] || die "version $target not found"
[[ "$(jq -r '.passed' "$DATASETS_DIR/$target/validation.json" 2>/dev/null)" == true ]] \
  || die "version $target has no passing validation.json"
# Regions with routing: a version built before the routing graph existed would leave Valhalla
# unable to start, so it is not a rollback target.
if [[ -f "$REGIONS_DIR/$REGION-routing.json" ]]; then
  [[ -s "$DATASETS_DIR/$target/valhalla/tiles.tar" ]] \
    || die "version $target has no routing graph (valhalla/tiles.tar); choose a newer version"
  # The API routes with the profiles the graph was validated with (manifest routing.profiles).
  [[ "$(jq -r '.routing.profiles // {} | length' "$DATASETS_DIR/$target/manifest.json")" -gt 0 ]] \
    || die "version $target has no routing profiles in its manifest (built before Phase 5); choose a newer version"
fi

switch_active "$target"
record_history rollback "$target" "$current"
log "active: $current -> $target"
echo "$target"
