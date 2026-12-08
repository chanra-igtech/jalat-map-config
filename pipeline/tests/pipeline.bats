#!/usr/bin/env bats
# Offline tests for the dataset pipeline. Run inside the test image:
#   docker build --target test -t jalat/map-pipeline:test pipeline/ && docker run --rm jalat/map-pipeline:test

SCRIPTS=/opt/pipeline/scripts
HELPERS=/opt/pipeline/tests/helpers

setup() {
  export MAP_DATA="$BATS_TEST_TMPDIR/map-data"
  export TEST_UPSTREAM="$BATS_TEST_TMPDIR/upstream"
  export REGIONS_DIR=/opt/pipeline/tests/regions
  export PLANETILER_JAR="$BATS_TEST_TMPDIR/planetiler.jar"
  mkdir -p "$TEST_UPSTREAM" "$BATS_TEST_TMPDIR/bin"
  touch "$PLANETILER_JAR"
  ln -sf "$HELPERS/fake-java" "$BATS_TEST_TMPDIR/bin/java"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  # The fake planetiler uses the test region's layers and sample points.
  set -a; source "$REGIONS_DIR/testland.env"; set +a
  DS="$MAP_DATA/testland/datasets"
}

# upstream <timestamp> [variant]: publish a new "Geofabrik" extract into $TEST_UPSTREAM.
upstream() {
  bash "$HELPERS/make_pbf.sh" "$TEST_UPSTREAM/testland-latest.osm.pbf" "$1" "${2:-a}"
  (cd "$TEST_UPSTREAM" && md5sum testland-latest.osm.pbf > testland-latest.osm.pbf.md5)
}

active() { basename "$(readlink "$MAP_DATA/testland/active")"; }

# ---------------------------------------------------------------- verify ---

@test "verify: accepts a good PBF with matching md5" {
  upstream 2026-12-07T21:21:35Z
  run "$SCRIPTS/verify.sh" testland "$TEST_UPSTREAM/testland-latest.osm.pbf" "$TEST_UPSTREAM/testland-latest.osm.pbf.md5"
  [ "$status" -eq 0 ]
  [[ "$output" == *'"replication_timestamp": "2026-12-07T21:21:35Z"'* ]]
}

@test "verify: rejects md5 mismatch" {
  upstream 2026-12-07T21:21:35Z
  echo "00000000000000000000000000000000  testland-latest.osm.pbf" > "$BATS_TEST_TMPDIR/bad.md5"
  run "$SCRIPTS/verify.sh" testland "$TEST_UPSTREAM/testland-latest.osm.pbf" "$BATS_TEST_TMPDIR/bad.md5"
  [ "$status" -ne 0 ]
  [[ "$output" == *"md5 mismatch"* ]]
}

@test "verify: rejects a truncated PBF" {
  upstream 2026-12-07T21:21:35Z
  f="$TEST_UPSTREAM/testland-latest.osm.pbf"
  head -c $(( $(stat -c %s "$f") - 40 )) "$f" > "$BATS_TEST_TMPDIR/trunc.pbf"
  run "$SCRIPTS/verify.sh" testland "$BATS_TEST_TMPDIR/trunc.pbf"
  [ "$status" -ne 0 ]
}

@test "verify: rejects a PBF outside the region bbox" {
  bash "$HELPERS/make_pbf.sh" "$BATS_TEST_TMPDIR/far.pbf" 2026-12-07T00:00:00Z a "13.0,100.0,14.0,101.0"
  run "$SCRIPTS/verify.sh" testland "$BATS_TEST_TMPDIR/far.pbf"
  [ "$status" -ne 0 ]
  [[ "$output" == *"outside EXPECTED_BBOX"* ]]
}

@test "verify: rejects a PBF without replication timestamp" {
  bash "$HELPERS/make_pbf.sh" "$BATS_TEST_TMPDIR/nots.pbf" none
  run "$SCRIPTS/verify.sh" testland "$BATS_TEST_TMPDIR/nots.pbf"
  [ "$status" -ne 0 ]
  [[ "$output" == *"replication_timestamp"* ]]
}

# -------------------------------------------------------------- download ---

@test "download: stores a timestamped snapshot, links latest, and reports unchanged" {
  upstream 2026-12-07T21:21:35Z
  run "$SCRIPTS/download.sh" testland
  [ "$status" -eq 0 ]
  [ -f "$MAP_DATA/testland/source/testland-20261207T212135Z.osm.pbf" ]
  [ "$(readlink "$MAP_DATA/testland/source/testland-latest.osm.pbf")" = "testland-20261207T212135Z.osm.pbf" ]
  run "$SCRIPTS/download.sh" testland
  [ "$status" -eq 3 ]
}

# -------------------------------------------------------------- validate ---

@test "validate: passes a complete dataset" {
  mkdir -p "$DS/2026-12-07.tmp"
  python3 "$HELPERS/make_mbtiles.py" "$DS/2026-12-07.tmp/testland.mbtiles"
  run "$SCRIPTS/validate.sh" testland "$DS/2026-12-07.tmp"
  [ "$status" -eq 0 ]
  [ "$(jq -r .passed "$DS/2026-12-07.tmp/validation.json")" = true ]
}

@test "validate: fails when an expected layer is missing" {
  mkdir -p "$DS/x.tmp"
  python3 "$HELPERS/make_mbtiles.py" "$DS/x.tmp/testland.mbtiles" --layers transportation,place
  run "$SCRIPTS/validate.sh" testland "$DS/x.tmp"
  [ "$status" -ne 0 ]
  [ "$(jq -r '.checks[] | select(.name=="metadata_vector_layers") | .passed' "$DS/x.tmp/validation.json")" = false ]
}

@test "validate: fails when a zoom level has no tiles" {
  mkdir -p "$DS/x.tmp"
  python3 "$HELPERS/make_mbtiles.py" "$DS/x.tmp/testland.mbtiles" --skip-zoom 7
  run "$SCRIPTS/validate.sh" testland "$DS/x.tmp"
  [ "$status" -ne 0 ]
  [[ "$output" == *"empty zooms=[7]"* ]]
}

@test "validate: fails when Khmer names are missing" {
  mkdir -p "$DS/x.tmp"
  python3 "$HELPERS/make_mbtiles.py" "$DS/x.tmp/testland.mbtiles" --no-km
  run "$SCRIPTS/validate.sh" testland "$DS/x.tmp"
  [ "$status" -ne 0 ]
  [[ "$output" == *"missing for ['km']"* ]]
}

@test "validate: fails when bounds fall outside the region" {
  mkdir -p "$DS/x.tmp"
  python3 "$HELPERS/make_mbtiles.py" "$DS/x.tmp/testland.mbtiles" --bounds 100,10,101,11
  run "$SCRIPTS/validate.sh" testland "$DS/x.tmp"
  [ "$status" -ne 0 ]
}

# ------------------------------------------------- full cycle + rollback ---

@test "update: initial-import publishes and activates the first version" {
  upstream 2026-12-07T21:21:35Z
  run "$SCRIPTS/update.sh" testland initial-import
  [ "$status" -eq 0 ]
  [ "${lines[-1]}" = "PUBLISHED 2026-12-07" ]
  [ "$(active)" = "2026-12-07" ]
  m="$DS/2026-12-07/manifest.json"
  [ "$(jq -r .osm_replication_timestamp "$m")" = "2026-12-07T21:21:35Z" ]
  [ "$(jq -r .previous_version "$m")" = null ]
  [ "$(jq -r '.tiles.sha256 | length' "$m")" = 64 ]
  [ ! -e "$DS/2026-12-07.tmp" ]
}

@test "update: unchanged source publishes nothing" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  run "$SCRIPTS/update.sh" testland update
  [ "$status" -eq 0 ]
  [ "${lines[-1]}" = "UNCHANGED" ]
}

@test "update: new data creates a new version; rollback returns to the previous one" {
  upstream 2026-12-07T21:21:35Z a
  "$SCRIPTS/update.sh" testland initial-import
  upstream 2026-12-08T21:00:00Z b
  run "$SCRIPTS/update.sh" testland update
  [ "$status" -eq 0 ]
  [ "$(active)" = "2026-12-08" ]
  [ "$(jq -r .previous_version "$DS/2026-12-08/manifest.json")" = "2026-12-07" ]

  run "$SCRIPTS/rollback.sh" testland
  [ "$status" -eq 0 ]
  [ "$(active)" = "2026-12-07" ]
  # The rolled-back-from version stays available.
  [ -f "$DS/2026-12-08/testland.mbtiles" ]
  run "$SCRIPTS/rollback.sh" testland 2026-12-08
  [ "$(active)" = "2026-12-08" ]
}

@test "rollback: refuses when there is no older version" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  run "$SCRIPTS/rollback.sh" testland
  [ "$status" -ne 0 ]
  [ "$(active)" = "2026-12-07" ]
}

@test "update: regenerate builds a second version for the same date" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  run "$SCRIPTS/update.sh" testland regenerate
  [ "$status" -eq 0 ]
  [ "${lines[-1]}" = "PUBLISHED 2026-12-07-2" ]
  [ "$(active)" = "2026-12-07-2" ]
}

@test "update: a pruned version's name is never reused" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  "$SCRIPTS/update.sh" testland regenerate
  rm -r "$DS/2026-12-07"            # as prune does; the history log still names it
  run "$SCRIPTS/update.sh" testland regenerate
  [ "$status" -eq 0 ]
  [ "${lines[-1]}" = "PUBLISHED 2026-12-07-3" ]
  [ "$(jq -r .previous_version "$DS/2026-12-07-3/manifest.json")" = "2026-12-07-2" ]
}

@test "update: failed validation keeps the active version and the staging dir" {
  upstream 2026-12-07T21:21:35Z a
  "$SCRIPTS/update.sh" testland initial-import
  upstream 2026-12-08T21:00:00Z b
  FAKE_PLANETILER_ARGS="--layers transportation" run "$SCRIPTS/update.sh" testland update
  [ "$status" -ne 0 ]
  [ "$(active)" = "2026-12-07" ]
  [ -f "$DS/2026-12-08.tmp/validation.json" ]
}

@test "update: build failure keeps the active version" {
  upstream 2026-12-07T21:21:35Z a
  "$SCRIPTS/update.sh" testland initial-import
  upstream 2026-12-08T21:00:00Z b
  FAKE_PLANETILER_FAIL=1 run "$SCRIPTS/update.sh" testland update
  [ "$status" -ne 0 ]
  [ "$(active)" = "2026-12-07" ]
}

@test "validate: size delta check blocks a suspicious shrink or growth" {
  upstream 2026-12-07T21:21:35Z a
  "$SCRIPTS/update.sh" testland initial-import
  upstream 2026-12-08T21:00:00Z b
  FAKE_PLANETILER_ARGS="--pad 400000" run "$SCRIPTS/update.sh" testland update
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAIL  size_delta"* ]]
  [ "$(active)" = "2026-12-07" ]
}

@test "prune: keeps KEEP_VERSIONS newest plus active and its rollback target" {
  for d in 01 02 03 04; do
    upstream "2026-12-${d}T00:00:00Z" "v$d"
    KEEP_VERSIONS=10 "$SCRIPTS/update.sh" testland update --force
  done
  # Roll back twice so that active is an older version.
  "$SCRIPTS/rollback.sh" testland
  "$SCRIPTS/rollback.sh" testland
  [ "$(active)" = "2026-12-02" ]
  run "$SCRIPTS/prune.sh" testland
  [ "$status" -eq 0 ]
  # KEEP_VERSIONS=2 → 03, 04 newest; 02 active; 01 rollback target of 02.
  [ -d "$DS/2026-12-01" ] && [ -d "$DS/2026-12-02" ] && [ -d "$DS/2026-12-03" ] && [ -d "$DS/2026-12-04" ]
  "$SCRIPTS/rollback.sh" testland 2026-12-04
  run "$SCRIPTS/prune.sh" testland
  [ ! -d "$DS/2026-12-01" ] && [ ! -d "$DS/2026-12-02" ]
  [ -d "$DS/2026-12-03" ] && [ -d "$DS/2026-12-04" ]
}

@test "lock: a second concurrent run is refused" {
  upstream 2026-12-07T21:21:35Z
  mkdir -p "$MAP_DATA/testland"
  exec 8>"$MAP_DATA/testland/.lock"
  flock -n 8
  run "$SCRIPTS/update.sh" testland initial-import
  [ "$status" -ne 0 ]
  [[ "$output" == *"holds the lock"* ]]
}

# ------------------------------------------------------------ incremental ---

@test "incremental: 'No new updates' and 'already up to date' both report unchanged" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  ln -sf "$HELPERS/fake-pyosmium" "$BATS_TEST_TMPDIR/bin/pyosmium-up-to-date"
  FAKE_PYOSMIUM=none run "$SCRIPTS/update.sh" testland update --incremental
  [ "$status" -eq 0 ] && [ "${lines[-1]}" = "UNCHANGED" ]
  FAKE_PYOSMIUM=uptodate run "$SCRIPTS/update.sh" testland update --incremental
  [ "$status" -eq 0 ] && [ "${lines[-1]}" = "UNCHANGED" ]
}

@test "incremental: a replication server error fails instead of reporting unchanged" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  ln -sf "$HELPERS/fake-pyosmium" "$BATS_TEST_TMPDIR/bin/pyosmium-up-to-date"
  FAKE_PYOSMIUM=error run "$SCRIPTS/update.sh" testland update --incremental
  [ "$status" -ne 0 ]
  [ "$(active)" = "2026-12-07" ]
}

@test "incremental: applied diffs without a header bbox still verify and publish" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  ln -sf "$HELPERS/fake-pyosmium" "$BATS_TEST_TMPDIR/bin/pyosmium-up-to-date"
  FAKE_PYOSMIUM=apply run "$SCRIPTS/update.sh" testland update --incremental
  [ "$status" -eq 0 ]
  [ "${lines[-1]}" = "PUBLISHED 2026-12-09" ]
  [ "$(readlink "$MAP_DATA/testland/source/testland-latest.osm.pbf")" = "testland-20261209T210000Z.osm.pbf" ]
  # The original extract bbox was carried forward, not the data bbox.
  [ "$(cat "$MAP_DATA/testland/source/testland-20261209T210000Z.osm.pbf.bbox")" = "104.91,11.56,104.93,11.58" ]
}

# ------------------------------------------------------------- geocoding ---

@test "admin-import: refuses to run without APP_DATABASE_URL" {
  unset APP_DATABASE_URL
  run "$SCRIPTS/admin-import.sh" testland
  [ "$status" -ne 0 ]
  [[ "$output" == *"APP_DATABASE_URL is not set"* ]]
}

@test "admin-import: rejects an archive with the wrong checksum and keeps nothing" {
  python3 -c 'import zipfile,sys; zipfile.ZipFile(sys.argv[1],"w").writestr("tst_admin1.geojson","{}")' "$TEST_UPSTREAM/admin.zip"
  export APP_DATABASE_URL=postgresql://unused@127.0.0.1:1/unused
  run "$SCRIPTS/admin-import.sh" testland
  [ "$status" -ne 0 ]
  [[ "$output" == *"checksum mismatch"* ]]
  [ -z "$(ls -A "$MAP_DATA/shared/admin/cod-ab-test")" ]
}

@test "admin-import: a matching checksum passes verification (then needs the database)" {
  python3 -c 'import zipfile,sys; zipfile.ZipFile(sys.argv[1],"w").writestr("tst_admin1.geojson","{\"type\":\"FeatureCollection\",\"features\":[]}")' "$TEST_UPSTREAM/admin.zip"
  export ADMIN_BOUNDARIES_SHA256="$(sha256sum "$TEST_UPSTREAM/admin.zip" | cut -d' ' -f1)"
  export APP_DATABASE_URL=postgresql://unused@127.0.0.1:1/unused
  run "$SCRIPTS/admin-import.sh" testland
  [ "$status" -ne 0 ]                        # no database in the offline suite
  [ -s "$MAP_DATA/shared/admin/cod-ab-test/2023-01-17.zip" ]
  [[ "$output" != *"checksum mismatch"* ]]
}

@test "geocode-index: rejects a malformed country list before touching any database" {
  export APP_DATABASE_URL=x NOMINATIM_DATABASE_URL=x GEOCODER_COUNTRY_CODES="kh'; DROP TABLE x; --"
  run "$SCRIPTS/geocode-index.sh" testland
  [ "$status" -ne 0 ]
  [[ "$output" == *"GEOCODER_COUNTRY_CODES must be"* ]]
}

@test "geocode-check: prints usage without a region" {
  run python3 "$SCRIPTS/geocode_check.py"
  [ "$status" -ne 0 ]
  [[ "$output" == *"usage: geocode_check.py"* ]]
}

# --------------------------------------------------------------- routing ---

# routing_config [min_bytes]: give testland a routing config (car only, no reference routes).
routing_config() {
  local r="$BATS_TEST_TMPDIR/regions"
  cp -r "$REGIONS_DIR" "$r"
  jq -n --argjson min "${1:-1}" \
    '{profiles: {car: {costing: "auto", costing_options: {}}}, graph_checks: {min_bytes: $min, routes: []}}' \
    > "$r/testland-routing.json"
  export REGIONS_DIR="$r"
}

@test "update: the published version carries a Valhalla graph and its build info" {
  upstream 2026-12-07T21:21:35Z
  run "$SCRIPTS/update.sh" testland initial-import
  [ "$status" -eq 0 ]
  [ -s "$DS/2026-12-07/valhalla/tiles.tar" ]
  [ -s "$DS/2026-12-07/valhalla/admins.sqlite" ]
  m="$DS/2026-12-07/manifest.json"
  [ "$(jq -r .routing.tool "$m")" = valhalla ]
  [ "$(jq -r .routing.tool_version "$m")" != unknown ]
  [ "$(jq -r .routing.bytes "$m")" -gt 0 ]
}

@test "validate: with a routing config, the graph is loaded and checked" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  routing_config 1
  run "$SCRIPTS/validate.sh" testland "$DS/2026-12-07"
  [ "$status" -eq 0 ]
  [[ "$output" == *"PASS  graph file"* ]]
  [ "$(jq -r .routing.passed "$DS/2026-12-07/validation.json")" = true ]
}

@test "validate: with a routing config, a missing graph fails validation" {
  mkdir -p "$DS/x.tmp"
  python3 "$HELPERS/make_mbtiles.py" "$DS/x.tmp/testland.mbtiles"
  routing_config 1
  run "$SCRIPTS/validate.sh" testland "$DS/x.tmp"
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAIL  graph file"* ]]
  [ "$(jq -r .passed "$DS/x.tmp/validation.json")" = false ]
  [ "$(jq -r .routing.passed "$DS/x.tmp/validation.json")" = false ]
}

@test "validate: a graph below min_bytes fails validation" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  routing_config 999999999999
  run "$SCRIPTS/validate.sh" testland "$DS/2026-12-07"
  [ "$status" -ne 0 ]
  [[ "$output" == *"FAIL  graph file"* ]]
}

@test "rollback: refuses a version without a routing graph when the region routes" {
  upstream 2026-12-07T21:21:35Z
  "$SCRIPTS/update.sh" testland initial-import
  "$SCRIPTS/update.sh" testland regenerate
  rm -r "$DS/2026-12-07/valhalla"
  routing_config 1
  run "$SCRIPTS/rollback.sh" testland
  [ "$status" -ne 0 ]
  [[ "$output" == *"no routing graph"* ]]
  [ "$(active)" = "2026-12-07-2" ]
}

@test "rollback: refuses a version whose manifest has no routing profiles" {
  upstream 2026-12-07T21:21:35Z
  routing_config 1
  "$SCRIPTS/update.sh" testland initial-import
  "$SCRIPTS/update.sh" testland regenerate
  [ "$(jq -r '.routing.profiles.car.costing' "$DS/2026-12-07-2/manifest.json")" = auto ]
  jq 'del(.routing.profiles)' "$DS/2026-12-07/manifest.json" > "$BATS_TEST_TMPDIR/m" && mv "$BATS_TEST_TMPDIR/m" "$DS/2026-12-07/manifest.json"
  run "$SCRIPTS/rollback.sh" testland
  [ "$status" -ne 0 ]
  [[ "$output" == *"no routing profiles"* ]]
}
