-- Official administrative boundaries (province / district / commune), owned by the pipeline.
-- Idempotent: applied before every admin-import.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE SCHEMA IF NOT EXISTS admin;

CREATE TABLE IF NOT EXISTS admin.sources (
  id            text PRIMARY KEY,           -- e.g. cod-ab-khm
  country       char(3) NOT NULL,
  version       text NOT NULL,              -- the publisher's dataset date
  url           text NOT NULL,
  sha256        text NOT NULL,
  license       text NOT NULL,
  osm_snapshot  text,                       -- OSM data used for Khmer names and unit types
  loaded_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin.units (
  pcode             text PRIMARY KEY,       -- COD-AB pcode, e.g. KHM.012.002.001
  country           char(3) NOT NULL,
  level             smallint NOT NULL CHECK (level BETWEEN 1 AND 3), -- 1 province, 2 district, 3 commune
  parent_pcode      text,
  code              integer,                -- national (NCDD) code, e.g. 120201
  name_en           text NOT NULL,          -- from the official source
  name_km           text,                   -- without the type prefix; NULL when unknown
  name_km_source    text CHECK (name_km_source IN ('osm')),
  unit_type         text CHECK (unit_type IN ('capital','province','khan','krong','srok','sangkat','khum')),
  unit_type_source  text CHECK (unit_type_source IN ('osm','rule')),
  osm_relation_id   bigint,                 -- the matched OSM boundary, if any
  osm_match         text CHECK (osm_match IN ('code','overlap')),
  osm_overlap       real,                   -- intersection / union of the two areas
  source_id         text NOT NULL REFERENCES admin.sources(id),
  geom              geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS units_geom_idx ON admin.units USING gist (geom);
CREATE INDEX IF NOT EXISTS units_level_idx ON admin.units (country, level);

-- Staging for admin-import (one JSON document per row).
CREATE UNLOGGED TABLE IF NOT EXISTS admin.stage_units (doc jsonb NOT NULL);
CREATE UNLOGGED TABLE IF NOT EXISTS admin.stage_osm (doc jsonb NOT NULL);
TRUNCATE admin.stage_units, admin.stage_osm;

-- Type implied by a Khmer name prefix, e.g. ខណ្ឌដូនពេញ -> khan.
CREATE OR REPLACE FUNCTION admin.km_prefix_type(name text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN n ~ '^រាជធានី' THEN 'capital'
    WHEN n ~ '^ខេត្ត'   THEN 'province'
    WHEN n ~ '^ខណ្ឌ'    THEN 'khan'
    WHEN n ~ '^ក្រុង'   THEN 'krong'
    WHEN n ~ '^ស្រុក'   THEN 'srok'
    WHEN n ~ '^សង្កាត់' THEN 'sangkat'
    WHEN n ~ '^ឃុំ'     THEN 'khum'
  END FROM (SELECT btrim(replace(name, U&'\200B', '')) AS n) s
$$;

-- Khmer name without the type prefix and zero-width spaces: ខណ្ឌដូនពេញ -> ដូនពេញ.
CREATE OR REPLACE FUNCTION admin.km_base_name(name text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(btrim(regexp_replace(replace(name, U&'\200B', ''),
         '^(រាជធានី|ខេត្ត|ខណ្ឌ|ក្រុង|ស្រុក|សង្កាត់|ឃុំ)\s*', '')), '')
$$;

-- Type implied by an English OSM name, e.g. "Khan Sen Sok", "Teuk Thla Commune".
CREATE OR REPLACE FUNCTION admin.en_name_type(name text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN name ~* '^khan\s'                          THEN 'khan'
    WHEN name ~* '^krong\s|\smunicipality$'         THEN 'krong'
    WHEN name ~* '^srok\s'                          THEN 'srok'
    WHEN name ~* '^sangkat\s|\squarter$'            THEN 'sangkat'
    WHEN name ~* '^khum\s|\scommune$'               THEN 'khum'
  END
$$;

-- English admin name reduced for comparison: "Ou Chrov Quarter" -> "ou chrov".
CREATE OR REPLACE FUNCTION admin.en_compare_key(name text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT btrim(regexp_replace(regexp_replace(lower(coalesce(name, '')),
    '\m(khan|krong|srok|sangkat|khum|commune|quarter|district|municipality|province)\M', ' ', 'g'),
    '[^a-z]+', ' ', 'g'))
$$;

-- Admin units for a point, province first: the deepest unit containing the point, then its
-- parents. With p_tolerance_m > 0, a point outside every polygon (the official coastline and
-- riverbanks are simplified, so waterfront addresses fall outside) takes the nearest unit
-- within that distance; distance_m says how far it was (0 = inside). Beyond the tolerance,
-- or with the default 0, fewer rows come back: nothing is guessed.
DROP FUNCTION IF EXISTS admin.lookup(double precision, double precision);
CREATE OR REPLACE FUNCTION admin.lookup(p_lon double precision, p_lat double precision,
                                        p_tolerance_m double precision DEFAULT 0)
RETURNS TABLE (level smallint, pcode text, code integer, name_en text, name_km text,
               unit_type text, source_id text, distance_m real)
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  WITH RECURSIVE pt AS (
    SELECT ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326) AS g,
           -- bounding-box margin in degrees (longitude degrees shrink with latitude)
           greatest(p_tolerance_m, 0) / (111320 * greatest(cos(radians(p_lat)), 0.1)) AS margin
  ), best AS (
    SELECT u.pcode, d.distance
    FROM pt, admin.units u
    CROSS JOIN LATERAL (SELECT CASE WHEN ST_Intersects(u.geom, pt.g) THEN 0
                                    ELSE ST_Distance(u.geom::geography, pt.g::geography) END AS distance) d
    WHERE u.geom && ST_Expand(pt.g, pt.margin) AND d.distance <= greatest(p_tolerance_m, 0)
    ORDER BY u.level DESC, d.distance
    LIMIT 1
  ), chain AS (
    SELECT u.level, u.pcode, u.parent_pcode, b.distance FROM admin.units u JOIN best b USING (pcode)
    UNION ALL
    SELECT p.level, p.pcode, p.parent_pcode, c.distance FROM admin.units p JOIN chain c ON p.pcode = c.parent_pcode
  )
  SELECT u.level, u.pcode, u.code, u.name_en, u.name_km, u.unit_type, u.source_id, c.distance::real
  FROM chain c JOIN admin.units u USING (pcode)
  ORDER BY u.level
$$;
