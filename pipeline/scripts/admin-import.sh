#!/usr/bin/env bash
# admin-import <region>: load the official admin boundaries (COD-AB) into the app database and
# attach Khmer names and unit types from matching OSM boundaries. Atomic per source; safe to
# rerun after every OSM update (OSM names improve over time).
source "$(dirname "$(readlink -f "$0")")/lib.sh"
STEP=admin-import

load_region "${1:-}"
[[ -n "${ADMIN_BOUNDARIES_URL:-}" ]] || die "region $REGION defines no ADMIN_BOUNDARIES_URL"
[[ -n "${APP_DATABASE_URL:-}" ]] || die "APP_DATABASE_URL is not set"
command -v psql >/dev/null || die "psql not found"
SQL_DIR="$PIPELINE_HOME/sql"
acquire_lock   # reads the source PBF, which download/update replace

dir="$SHARED_DIR/admin/$ADMIN_SOURCE_ID"
archive="$dir/$ADMIN_BOUNDARIES_VERSION.zip"
mkdir -p "$dir"
if [[ ! -s "$archive" ]] || ! echo "$ADMIN_BOUNDARIES_SHA256  $archive" | sha256sum -c --status -; then
  log "downloading $ADMIN_SOURCE_ID $ADMIN_BOUNDARIES_VERSION"
  curl -fsSL --retry 3 -o "$archive.part" "$ADMIN_BOUNDARIES_URL"
  echo "$ADMIN_BOUNDARIES_SHA256  $archive.part" | sha256sum -c --status - \
    || { rm -f "$archive.part"; die "checksum mismatch for $ADMIN_BOUNDARIES_URL (the publisher may have released a new version: review it, then update ADMIN_BOUNDARIES_SHA256 and ADMIN_BOUNDARIES_VERSION)"; }
  mv -f "$archive.part" "$archive"
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
python3 -m zipfile -e "$archive" "$work/src"

log "staging official units"
for entry in $ADMIN_FILES; do
  level="${entry%%:*}" file="$work/src/${entry#*:}"
  [[ -f "$file" ]] || die "archive lacks ${entry#*:}"
  jq -c --argjson l "$level" '.features[] | .properties as $p | {
      level: $l,
      pcode: $p["adm\($l)_pcode"],
      parent: (if $l > 1 then $p["adm\($l - 1)_pcode"] else null end),
      code: $p["adm\($l)_srcid"],
      name: $p["adm\($l)_name"],
      geometry: .geometry }' "$file"
done > "$work/units.jsonl"

log "extracting OSM admin boundaries from $(basename "$(readlink -f "$LATEST_PBF")")"
osm_levels="$(for e in $ADMIN_OSM_LEVELS; do printf '"%s",' "${e#*:}"; done)"
osmium tags-filter -o "$work/admin.osm.pbf" "$LATEST_PBF" r/boundary=administrative 2>/dev/null
osmium export "$work/admin.osm.pbf" -f geojsonseq -a type,id --geometry-types=polygon \
    -x print_record_separator=false 2>/dev/null \
  | jq -c --argjson levels "[${osm_levels%,}]" '.properties as $p
      | select(($p["@type"] == "relation") and ($levels | index($p.admin_level)))
      | { osm_id: $p["@id"], admin_level: $p.admin_level, code: ($p["ISO3166-2"] // $p.ref),
          name: $p.name, name_km: $p["name:km"], name_en: $p["name:en"],
          official_name: $p.official_name, border_type: $p.border_type, geometry: .geometry }' \
  > "$work/osm.jsonl"
osm_snapshot="$(osmium fileinfo -g header.option.osmosis_replication_timestamp "$LATEST_PBF" 2>/dev/null || true)"
log "staged $(wc -l < "$work/units.jsonl") official units and $(wc -l < "$work/osm.jsonl") OSM boundaries"

export PGAPPNAME=map-pipeline PGOPTIONS="-c client_min_messages=warning"
psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f "$SQL_DIR/admin-schema.sql"
copy="WITH (FORMAT csv, QUOTE e'\x01', DELIMITER e'\x02')"   # one JSON document per line
psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "\copy admin.stage_units(doc) FROM STDIN $copy" < "$work/units.jsonl"
psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "\copy admin.stage_osm(doc) FROM STDIN $copy" < "$work/osm.jsonl"

log "loading (single transaction)"
psql "$APP_DATABASE_URL" -X -q --single-transaction -v ON_ERROR_STOP=1 \
  -v source_id="$ADMIN_SOURCE_ID" -v country="$ADMIN_COUNTRY" -v version="$ADMIN_BOUNDARIES_VERSION" \
  -v url="$ADMIN_BOUNDARIES_URL" -v sha256="$ADMIN_BOUNDARIES_SHA256" -v license="$ADMIN_BOUNDARIES_LICENSE" \
  -v osm_snapshot="$osm_snapshot" -v capital_pcode="${ADMIN_CAPITAL_PCODE:-}" -v level_map="$ADMIN_OSM_LEVELS" \
  -f "$SQL_DIR/admin-load.sql"

expected="${ADMIN_EXPECTED_UNITS:-}"
if [[ -n "$expected" ]]; then
  actual="$(psql "$APP_DATABASE_URL" -X -At -c \
    "SELECT string_agg(level || ':' || n, ' ' ORDER BY level) FROM (SELECT level, count(*) n FROM admin.units WHERE source_id = '$ADMIN_SOURCE_ID' GROUP BY level) s")"
  [[ "$actual" == "$expected" ]] || die "unit counts $actual, expected $expected"
fi
record_history admin-import "$ADMIN_SOURCE_ID@$ADMIN_BOUNDARIES_VERSION" "osm=${osm_snapshot:-unknown}"
log "done"
