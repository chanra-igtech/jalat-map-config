#!/usr/bin/env bash
# build-tiles.sh <region> <pbf> <staging-dir>
#
# Generate OpenMapTiles-schema vector tiles (MBTiles) with Planetiler.
# Writes <staging-dir>/<region>.mbtiles and <staging-dir>/build-info.json.
# The staging dir must be a datasets/<version>.tmp dir; the live dataset is never written to.
source "$(dirname "$0")/lib.sh"
STEP=build-tiles

region="${1:-}"; pbf="${2:-}"; out="${3:-}"
load_region "$region"
[[ -f "$pbf" ]] || die "PBF not found: $pbf"
[[ -n "$out" && "$out" == *.tmp ]] || die "staging dir must end in .tmp (got '$out')"
[[ -f "$PLANETILER_JAR" ]] || die "planetiler jar not found at $PLANETILER_JAR"
mkdir -p "$out"

sources_dir="$SHARED_DIR/planetiler-sources"
mkdir -p "$sources_dir"
mbtiles="$out/$REGION.mbtiles"
planetiler_tmp="$out/.planetiler-tmp"

bounds="$(pbf_bbox "$pbf")" || die "cannot determine bounds of $pbf"
log "planetiler: $(basename "$pbf") -> $mbtiles (bounds=$bounds languages=$LANGUAGES maxzoom=$MAXZOOM)"
started=$(date +%s)
# Water polygons, Natural Earth and lake centerlines are fetched once into the shared
# sources dir and reused. Planetiler range-requests only what the bounds need (~50 MB for Cambodia).
java "-Xmx$JAVA_XMX" -jar "$PLANETILER_JAR" \
  --osm_path="$pbf" \
  --bounds="$bounds" \
  --output="$mbtiles" \
  --force \
  --download \
  --water_polygons_path="$sources_dir/water-polygons-split-3857.zip" \
  --natural_earth_path="$sources_dir/natural_earth_vector.sqlite.zip" \
  --lake_centerlines_path="$sources_dir/lake_centerline.shp.zip" \
  --tmpdir="$planetiler_tmp" \
  --languages="$LANGUAGES" \
  --maxzoom="$MAXZOOM" \
  --render_maxzoom="$MAXZOOM" \
  --nodemap_type=sparsearray \
  --storage=ram \
  ${PLANETILER_EXTRA_ARGS:-}
rm -rf "$planetiler_tmp"
[[ -s "$mbtiles" ]] || die "planetiler produced no output"
elapsed=$(( $(date +%s) - started ))

planetiler_version="$(sed -n 's/^version=//p' "${PLANETILER_JAR%.jar}.version" 2>/dev/null || true)"
jq -n \
  --arg pbf "$(basename "$pbf")" \
  --arg pbf_md5 "$(file_md5 "$pbf")" \
  --arg osm_ts "$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$pbf")" \
  --arg planetiler "${planetiler_version:-unknown}" \
  --arg languages "$LANGUAGES" \
  --argjson maxzoom "$MAXZOOM" \
  --argjson seconds "$elapsed" \
  '{source_pbf: $pbf, source_md5: $pbf_md5, osm_replication_timestamp: $osm_ts,
    tiles: {tool: "planetiler", tool_version: $planetiler, schema: "openmaptiles",
            languages: ($languages | split(",")), maxzoom: $maxzoom, build_seconds: $seconds}}' \
  > "$out/build-info.json"
log "done in ${elapsed}s, $(file_size "$mbtiles") bytes"
