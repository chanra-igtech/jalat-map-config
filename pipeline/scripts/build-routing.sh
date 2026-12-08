#!/usr/bin/env bash
# build-routing.sh <region> <pbf> <staging-dir>
#
# Build the Valhalla routing graph from the same PBF as the tiles, so a dataset version's tiles
# and routing describe the same road network. Writes into <staging-dir>/valhalla/:
#   tiles.tar      the graph as one indexed tar (Valhalla memory-maps it)
#   admins.sqlite  admin areas (country-specific access rules, border crossings)
# and adds a "routing" section to <staging-dir>/build-info.json.
# Not built: timezones (one zone, no time-dependent routing), elevation (no DEM; Cambodia's
# delivery areas are flat), traffic (no live data). See docs/routing-limitations.md.
source "$(dirname "$0")/lib.sh"
STEP=build-routing

region="${1:-}"; pbf="${2:-}"; out="${3:-}"
load_region "$region"
[[ -f "$pbf" ]] || die "PBF not found: $pbf"
[[ -n "$out" && "$out" == *.tmp ]] || die "staging dir must end in .tmp (got '$out')"
[[ -f "$out/build-info.json" ]] || die "$out/build-info.json missing; build tiles first"
command -v valhalla_build_tiles >/dev/null || die "valhalla tools not installed"

dest="$out/valhalla"
work="$out/.valhalla-tmp"
rm -rf "$dest" "$work"
mkdir -p "$dest" "$work/tiles"
config="$work/valhalla.json"

valhalla_build_config \
  --mjolnir-tile-dir "$work/tiles" \
  --mjolnir-tile-extract "$dest/tiles.tar" \
  --mjolnir-admin "$dest/admins.sqlite" \
  --mjolnir-timezone "" \
  --mjolnir-traffic-extract "" \
  --mjolnir-concurrency "${ROUTING_BUILD_THREADS:-$(nproc)}" \
  > "$config"

started=$(date +%s)
log "admins: $(basename "$pbf")"
valhalla_build_admins --config "$config" "$pbf" > "$work/admins.log" 2>&1 \
  || { tail -n 20 "$work/admins.log" >&2; die "valhalla_build_admins failed"; }
log "graph: $(basename "$pbf")"
valhalla_build_tiles --config "$config" "$pbf" > "$work/tiles.log" 2>&1 \
  || { tail -n 20 "$work/tiles.log" >&2; die "valhalla_build_tiles failed"; }
log "extract: tiles.tar"
valhalla_build_extract --config "$config" --overwrite > "$work/extract.log" 2>&1 \
  || { tail -n 20 "$work/extract.log" >&2; die "valhalla_build_extract failed"; }
[[ -s "$dest/tiles.tar" ]] || die "no tiles.tar produced"
elapsed=$(( $(date +%s) - started ))
tile_files=$(find "$work/tiles" -name '*.gph' | wc -l)
rm -rf "$work"

version="$("${VALHALLA_PYTHON:-python3}" -c 'import valhalla; print(valhalla.__version__)' 2>/dev/null || echo unknown)"
# The profiles (costing + options) travel with the graph they were validated on, so the API
# always applies the costing that `validate` checked against this exact graph.
profiles='{}'
[[ -f "$REGIONS_DIR/$REGION-routing.json" ]] && profiles="$(jq -c '.profiles' "$REGIONS_DIR/$REGION-routing.json")"
jq --arg v "$version" --argjson s "$elapsed" --argjson n "$tile_files" \
   --argjson bytes "$(file_size "$dest/tiles.tar")" --argjson profiles "$profiles" \
   '.routing = {tool: "valhalla", tool_version: $v, build_seconds: $s, graph_tiles: $n,
                file: "valhalla/tiles.tar", bytes: $bytes, profiles: $profiles}' \
   "$out/build-info.json" > "$out/build-info.json.new" && mv -f "$out/build-info.json.new" "$out/build-info.json"
log "done in ${elapsed}s: $tile_files graph tiles, $(file_size "$dest/tiles.tar") bytes"
