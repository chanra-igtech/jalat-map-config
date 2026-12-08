-- Self-test of the admin and geocoding SQL against a real PostGIS. Synthetic rows only, inside
-- a transaction that is rolled back. It briefly locks the geocoding tables (TRUNCATE), so on a
-- live database run it off-peak. Run: map-pipeline db-selftest
\set ON_ERROR_STOP on
\o /dev/null
BEGIN;

CREATE FUNCTION pg_temp.eq(got anyelement, want anyelement, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION 'FAIL %: got %, want %', what, got, want; END IF;
END $$;

-- name helpers -----------------------------------------------------------------------------
SELECT pg_temp.eq(admin.km_prefix_type('ខណ្ឌដូនពេញ'), 'khan', 'khmer prefix khan');
SELECT pg_temp.eq(admin.km_prefix_type('រាជធានីភ្នំពេញ'), 'capital', 'khmer prefix capital');
SELECT pg_temp.eq(admin.km_prefix_type('ឃុំទឹកថ្លា'), 'khum', 'khmer prefix khum');
SELECT pg_temp.eq(admin.km_prefix_type('ច្បារមន'), NULL::text, 'no prefix');
SELECT pg_temp.eq(admin.km_base_name('សង្កាត់ផ្សារថ្មីទី ២'), 'ផ្សារថ្មីទី ២', 'strip sangkat prefix');
SELECT pg_temp.eq(admin.km_base_name(U&'ព្រះរាជាណាចក្រ\200Bកម្ពុជា'), 'ព្រះរាជាណាចក្រកម្ពុជា', 'strip zero-width space');
SELECT pg_temp.eq(admin.en_name_type('Teuk Thla Commune'), 'khum', 'english commune');
SELECT pg_temp.eq(admin.en_name_type('Khan Sen Sok'), 'khan', 'english khan');
SELECT pg_temp.eq(admin.en_name_type('Chbar Mon'), NULL::text, 'english no type');
SELECT pg_temp.eq(admin.en_compare_key('Ou Chrov Quarter'), 'ou chrov', 'compare key');
SELECT pg_temp.eq(geocoding.normalize('  Phsar   Thmei, Street #67 '), 'phsar thmei street 67', 'normalize latin');
SELECT pg_temp.eq(geocoding.normalize('ផ្លូវ ៦៧'), 'ផ្លូវ 67', 'khmer digits, coeng kept');
SELECT pg_temp.eq(geocoding.normalize(U&'ផ្សារ\200Bធំថ្មី។'), 'ផ្សារធំថ្មី', 'zero-width and khan sign removed');
SELECT pg_temp.eq(geocoding.normalize('ផ្សារថ្មីទី ២'), 'ផ្សារថ្មីទី 2', 'sangkat number');
SELECT pg_temp.eq(geocoding.normalize('ផ្សារធំថ្មី'), normalize('ផ្សារធំថ្មី', NFC), 'khmer word unchanged');
SELECT pg_temp.eq(geocoding.normalize('Café Lóng'), 'cafe long', 'latin accents');
SELECT pg_temp.eq(geocoding.like_escape('50%_off'), '50\%\_off', 'like escape');

-- admin.lookup on synthetic units: a 1x1 degree province split into two districts, each with one commune.
INSERT INTO admin.sources (id, country, version, url, sha256, license)
VALUES ('selftest', 'TST', 'x', 'x', 'x', 'x');
INSERT INTO admin.units (pcode, country, level, parent_pcode, code, name_en, unit_type, source_id, geom) VALUES
  ('TST.01',        'TST', 1, NULL,      1,    'P',  'province', 'selftest', ST_Multi(ST_MakeEnvelope(50, 0, 51, 1, 4326))),
  ('TST.01.01',     'TST', 2, 'TST.01',  101,  'DW', 'srok',     'selftest', ST_Multi(ST_MakeEnvelope(50, 0, 50.5, 1, 4326))),
  ('TST.01.02',     'TST', 2, 'TST.01',  102,  'DE', 'krong',    'selftest', ST_Multi(ST_MakeEnvelope(50.5, 0, 51, 1, 4326))),
  ('TST.01.01.01',  'TST', 3, 'TST.01.01', 10101, 'CW', 'khum',  'selftest', ST_Multi(ST_MakeEnvelope(50, 0, 50.5, 1, 4326))),
  ('TST.01.02.01',  'TST', 3, 'TST.01.02', 10201, 'CE', 'sangkat','selftest', ST_Multi(ST_MakeEnvelope(50.5, 0, 51, 1, 4326)));

SELECT pg_temp.eq((SELECT string_agg(pcode, ' ' ORDER BY level) FROM admin.lookup(50.75, 0.5)),
                  'TST.01 TST.01.02 TST.01.02.01', 'lookup inside');
SELECT pg_temp.eq((SELECT max(distance_m) FROM admin.lookup(50.75, 0.5)), 0::real, 'lookup inside distance');
-- 0.001 degrees east of the province edge at the equator is about 111 m.
SELECT pg_temp.eq((SELECT count(*) FROM admin.lookup(51.001, 0.5)), 0::bigint, 'outside, no tolerance');
SELECT pg_temp.eq((SELECT string_agg(pcode, ' ' ORDER BY level) FROM admin.lookup(51.001, 0.5, 250)),
                  'TST.01 TST.01.02 TST.01.02.01', 'outside, within tolerance');
SELECT pg_temp.eq((SELECT round(max(distance_m)) FROM admin.lookup(51.001, 0.5, 250)), 111::double precision, 'tolerance distance');
SELECT pg_temp.eq((SELECT count(*) FROM admin.lookup(51.01, 0.5, 250)), 0::bigint, 'beyond tolerance');

-- geocoding.suggest on synthetic places --------------------------------------------------------
TRUNCATE geocoding.places, geocoding.place_names;  -- rolled back below
INSERT INTO geocoding.places (place_id, osm_type, osm_id, class, type, rank_search, importance, names, lon, lat, parent_place_id, postcode) VALUES
  (1, 'R', 11, 'boundary', 'administrative', 8,  0.6,  '{"name":"ខេត្តរតនគិរី","name:en":"Ratanakiri"}', 107.0, 13.7, NULL, NULL),
  (2, 'N', 12, 'amenity',  'restaurant',     30, 0.05, '{"name":"រតនគិរី"}',                            104.9, 11.5, NULL, NULL),
  (3, 'W', 13, 'highway',  'primary',        26, 0.1,  '{"name":"Street 51"}',                          104.92, 11.56, 99, NULL),
  (4, 'W', 14, 'highway',  'primary',        26, 0.1,  '{"name":"Street 51"}',                          104.92, 11.57, 99, NULL),
  (5, 'N', 15, 'amenity',  'marketplace',    30, 0.3,  '{"name":"Central Market","name:km":"ផ្សារធំថ្មី"}', 104.921, 11.5697, NULL, '120202');
INSERT INTO geocoding.place_names (place_id, key, name, norm)
SELECT p.place_id, e.key, e.value, geocoding.normalize(e.value)
FROM geocoding.places p CROSS JOIN LATERAL jsonb_each_text(p.names) e;

SELECT pg_temp.eq((SELECT osm_id FROM geocoding.suggest('រតនគិរី', 1)), 11::bigint, 'khmer substring finds the province first');
SELECT pg_temp.eq((SELECT count(*) FROM geocoding.suggest('រតនគិរី', 5)), 2::bigint, 'khmer substring finds both');
SELECT pg_temp.eq((SELECT osm_id FROM geocoding.suggest('Central Mark', 1)), 15::bigint, 'unfinished last word');
SELECT pg_temp.eq((SELECT osm_id FROM geocoding.suggest('Centrl Market', 1)), 15::bigint, 'misspelling');
SELECT pg_temp.eq((SELECT postcode FROM geocoding.suggest('ផ្សារធំ', 1)), '120202', 'own postcode returned');
SELECT pg_temp.eq((SELECT count(*) FROM geocoding.suggest('Street 51', 5)), 1::bigint, 'street segments collapsed');
SELECT pg_temp.eq((SELECT count(*) FROM geocoding.suggest('x', 5)), 0::bigint, 'one-character query');
SELECT pg_temp.eq((SELECT count(*) FROM geocoding.suggest('100%', 5)), 0::bigint, 'LIKE wildcard is literal');

ROLLBACK;
\echo db-selftest: all checks passed
