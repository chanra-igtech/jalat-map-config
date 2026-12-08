#!/usr/bin/env bash
# geocode-index <region>: rebuild the autocomplete / Khmer substring index (geocoding.places,
# geocoding.place_names in the app database) from Nominatim's placex table. Built in new tables
# and swapped in one transaction, so readers never see a partial index. Run after Nominatim
# replication (daily) and after a reimport.
source "$(dirname "$(readlink -f "$0")")/lib.sh"
STEP=geocode-index
load_region "${1:-}"
: "${APP_DATABASE_URL:?APP_DATABASE_URL is not set}"
: "${NOMINATIM_DATABASE_URL:?NOMINATIM_DATABASE_URL is not set}"
[[ "${GEOCODER_COUNTRY_CODES:-}" =~ ^[a-z]{2}(,[a-z]{2})*$ ]] || die "GEOCODER_COUNTRY_CODES must be like 'kh' or 'kh,la'"
SQL_DIR="$PIPELINE_HOME/sql"
export PGAPPNAME=map-pipeline PGOPTIONS="-c client_min_messages=warning"
countries="'${GEOCODER_COUNTRY_CODES//,/\',\'}'"
app() { psql "$APP_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }

app -f "$SQL_DIR/geocoding-schema.sql"
app <<'SQL'
DROP TABLE IF EXISTS geocoding.places_new, geocoding.place_names_new;
CREATE TABLE geocoding.places_new (LIKE geocoding.places INCLUDING DEFAULTS);
CREATE TABLE geocoding.place_names_new (LIKE geocoding.place_names INCLUDING DEFAULTS);
SQL

log "exporting named places from Nominatim ($GEOCODER_COUNTRY_CODES)"
# Default importance when Nominatim has none: Nominatim's own formula.
psql "$NOMINATIM_DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -c "\copy (
  SELECT place_id, osm_type, osm_id, class, type, rank_search,
         coalesce(importance, 0.40001 - rank_search / 75.0),
         hstore_to_json(name), ST_X(centroid), ST_Y(centroid), parent_place_id,
         address->'postcode'
  FROM placex
  WHERE name IS NOT NULL AND linked_place_id IS NULL AND indexed_status = 0
    AND country_code IN ($countries) AND rank_search BETWEEN 4 AND 30
) TO STDOUT WITH (FORMAT csv)" \
  | app -c "\copy geocoding.places_new (place_id, osm_type, osm_id, class, type, rank_search, importance, names, lon, lat, parent_place_id, postcode) FROM STDIN WITH (FORMAT csv)"

log "building the name index"
nominatim_updated="$(psql "$NOMINATIM_DATABASE_URL" -X -At -c "SELECT lastimportdate FROM import_status LIMIT 1" 2>/dev/null || true)"
app --single-transaction -v updated="$nominatim_updated" <<'SQL'
INSERT INTO geocoding.place_names_new (place_id, key, name, norm)
SELECT p.place_id, e.key, v.name, geocoding.normalize(v.name)
FROM geocoding.places_new p
CROSS JOIN LATERAL jsonb_each_text(p.names) e
CROSS JOIN LATERAL regexp_split_to_table(e.value, '\s*;\s*') AS v(name)
WHERE e.key ~ '^(name|name:(km|en)|alt_name|old_name|short_name|official_name|loc_name|int_name)(:(km|en))?$'
  AND v.name <> '';
DELETE FROM geocoding.place_names_new WHERE norm = '';

ALTER TABLE geocoding.places_new ADD PRIMARY KEY (place_id);
CREATE INDEX ON geocoding.place_names_new USING gin (norm gin_trgm_ops);
CREATE INDEX ON geocoding.place_names_new (place_id);
CREATE INDEX ON geocoding.places_new (osm_type, osm_id);
ANALYZE geocoding.places_new;
ANALYZE geocoding.place_names_new;

DO $$ BEGIN
  IF (SELECT count(*) FROM geocoding.places_new) < 1000 THEN
    RAISE EXCEPTION 'only % places exported; refusing to replace the index', (SELECT count(*) FROM geocoding.places_new);
  END IF;
END $$;

DROP TABLE geocoding.places, geocoding.place_names;
ALTER TABLE geocoding.places_new RENAME TO places;
ALTER TABLE geocoding.place_names_new RENAME TO place_names;
INSERT INTO geocoding.index_info (built_at, nominatim_data_updated, places, names)
VALUES (now(), nullif(:'updated', '')::timestamptz,
        (SELECT count(*) FROM geocoding.places), (SELECT count(*) FROM geocoding.place_names))
ON CONFLICT (id) DO UPDATE SET built_at = EXCLUDED.built_at,
  nominatim_data_updated = EXCLUDED.nominatim_data_updated, places = EXCLUDED.places, names = EXCLUDED.names;
SQL
app -At -c "SELECT format('index: %s places, %s names, Nominatim data %s', places, names, nominatim_data_updated) FROM geocoding.index_info" >&2
