#!/usr/bin/env bash
# validate.sh <region> <dataset-dir>
#
# Validate the dataset in <dataset-dir> (a staging .tmp dir, or a published version).
# Writes <dataset-dir>/validation.json. Exits non-zero if any check fails.
# Set FORCE_SIZE_DELTA=1 to accept a large size change you expected (e.g. after a style or schema change).
source "$(dirname "$0")/lib.sh"
STEP=validate

region="${1:-}"; dir="${2:-}"
load_region "$region"
[[ -d "$dir" ]] || die "dataset dir not found: $dir"
mbtiles="$dir/$REGION.mbtiles"
[[ -f "$mbtiles" ]] || die "missing $mbtiles"

args=("$mbtiles" "$dir/validation.json")
active="$(active_version)"
if [[ -n "$active" && "$(readlink -f "$dir")" != "$(readlink -f "$DATASETS_DIR/$active")" ]]; then
  args+=(--previous "$DATASETS_DIR/$active/$REGION.mbtiles")
fi

log "validating $mbtiles"
tiles_ok=1
python3 "$SCRIPTS_DIR/validate_mbtiles.py" "${args[@]}" || tiles_ok=0

# Routing graph: required when the region defines routing profiles.
if [[ -f "$REGIONS_DIR/$REGION-routing.json" ]]; then
  log "validating the routing graph"
  rargs=("$dir" "$dir/validation-routing.json")
  if [[ -n "$active" && "$(readlink -f "$dir")" != "$(readlink -f "$DATASETS_DIR/$active")" ]]; then
    rargs+=(--previous "$DATASETS_DIR/$active/valhalla/tiles.tar")
  fi
  routing_ok=1
  REGIONS_DIR="$REGIONS_DIR" ROUTING_SOURCE_PBF="${ROUTING_SOURCE_PBF:-$(readlink -f "$LATEST_PBF" 2>/dev/null || true)}" \
    "${VALHALLA_PYTHON:-python3}" "$SCRIPTS_DIR/validate_routing.py" "${rargs[@]}" 2>"$dir/.validate-routing.log" || routing_ok=0
  grep -E '^(PASS|FAIL)  ' "$dir/.validate-routing.log" >&2 || true
  (( routing_ok )) || tail -n 5 "$dir/.validate-routing.log" >&2
  rm -f "$dir/.validate-routing.log"
  [[ -s "$dir/validation-routing.json" ]] \
    || echo '{"passed":false,"checks":[{"name":"routing validator","passed":false,"detail":"validator crashed"}]}' > "$dir/validation-routing.json"
  jq -s '.[0] + {routing: .[1], passed: (.[0].passed and .[1].passed)}' \
    "$dir/validation.json" "$dir/validation-routing.json" > "$dir/validation.json.new"
  mv -f "$dir/validation.json.new" "$dir/validation.json"
  rm -f "$dir/validation-routing.json"
  (( routing_ok )) || tiles_ok=0
fi

if (( tiles_ok )); then
  log "validation passed"
else
  die "validation failed; see $dir/validation.json"
fi
