#!/usr/bin/env bash
# publish.sh <region> <staging-dir>
#
# Publish a validated staging dir (datasets/<version>.tmp):
#   1. require validation.json with passed=true
#   2. write manifest.json
#   3. rename <version>.tmp to <version> (atomic, same filesystem)
#   4. atomically repoint `active` at the new version
# Prints the published version on stdout.
#
# This doesn't restart services. The host wrapper (bin/map-pipeline-run.sh) reloads
# the tile server and routing engine and rolls back if their health checks fail.
source "$(dirname "$0")/lib.sh"
STEP=publish

region="${1:-}"; staging="${2:-}"
load_region "$region"
staging="${staging%/}"
[[ -d "$staging" && "$staging" == *.tmp ]] || die "not a staging dir: $staging"
[[ "$(dirname "$(readlink -f "$staging")")" == "$(readlink -f "$DATASETS_DIR")" ]] \
  || die "staging dir must be inside $DATASETS_DIR"
version="$(basename "$staging" .tmp)"
final="$DATASETS_DIR/$version"
[[ ! -e "$final" ]] || die "version $version already exists"

[[ "$(jq -r '.passed' "$staging/validation.json" 2>/dev/null)" == true ]] \
  || die "$staging has no passing validation.json; run validate first"
[[ -f "$staging/build-info.json" ]] || die "$staging has no build-info.json"

mbtiles="$staging/$REGION.mbtiles"
log "hashing $(basename "$mbtiles")"
sha256="$(sha256sum "$mbtiles" | awk '{print $1}')"
previous="$(active_version)"

jq -n \
  --arg version "$version" \
  --arg region "$REGION" \
  --arg region_name "$REGION_NAME" \
  --arg published_at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg previous "$previous" \
  --arg sha256 "$sha256" \
  --slurpfile build "$staging/build-info.json" \
  --slurpfile validation "$staging/validation.json" \
  '($validation[0].summary) as $s
   | ($s.center // "" | split(",") | map(tonumber? // empty)) as $center
   | {
      version: $version,
      region: $region,
      region_name: $region_name,
      published_at: $published_at,
      previous_version: (if $previous == "" then null else $previous end),
      osm_replication_timestamp: $build[0].osm_replication_timestamp,
      source: {pbf: $build[0].source_pbf, md5: $build[0].source_md5},
      tiles: ($build[0].tiles + {
        file: ($region + ".mbtiles"),
        sha256: $sha256,
        bytes: $s.bytes,
        tile_count: $s.tile_count,
        bounds: $s.bounds,
        center: (if ($center | length) >= 2 then $center else null end),
        minzoom: (($s.minzoom // "0") | tonumber),
        maxzoom: (($s.maxzoom // "14") | tonumber),
        vector_layers: $s.vector_layers
      }),
      routing: ($build[0].routing // null),
      artifacts: ($build[0].artifacts // {})
    }' > "$staging/manifest.json"

mv -T "$staging" "$final"
switch_active "$version"
record_history publish "$version" "$previous"
log "published $version (previous: ${previous:-none})"
echo "$version"
