-- Replaces one source's units atomically (run with psql --single-transaction).
-- Variables: source_id country version url sha256 license osm_snapshot capital_pcode level_map
\set ON_ERROR_STOP on

CREATE TEMP TABLE new_units ON COMMIT DROP AS
SELECT doc->>'pcode' AS pcode,
       (doc->>'level')::smallint AS level,
       doc->>'parent' AS parent_pcode,
       nullif(regexp_replace(doc->>'code', '\D', '', 'g'), '')::integer AS code,
       doc->>'name' AS name_en,
       ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(doc->>'geometry'), 4326)), 3)) AS geom
FROM admin.stage_units;

DO $$ BEGIN
  IF (SELECT count(*) FROM new_units) = 0 THEN RAISE EXCEPTION 'no admin units staged'; END IF;
  IF EXISTS (SELECT 1 FROM new_units WHERE pcode IS NULL OR name_en IS NULL OR ST_IsEmpty(geom)) THEN
    RAISE EXCEPTION 'staged units with a missing pcode, name or geometry';
  END IF;
END $$;

CREATE TEMP TABLE osm_admin ON COMMIT DROP AS
SELECT (doc->>'osm_id')::bigint AS osm_id,
       (doc->>'admin_level')::integer AS admin_level,
       nullif(regexp_replace(coalesce(doc->>'code', ''), '\D', '', 'g'), '')::integer AS code,
       doc->>'name' AS name, doc->>'name_km' AS name_km, doc->>'name_en' AS name_en,
       doc->>'official_name' AS official_name, doc->>'border_type' AS border_type,
       ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(doc->>'geometry'), 4326)), 3)) AS geom
FROM admin.stage_osm;
CREATE INDEX ON osm_admin USING gist (geom);
ANALYZE osm_admin;

CREATE TEMP TABLE level_map ON COMMIT DROP AS
SELECT split_part(x, ':', 1)::smallint AS level, split_part(x, ':', 2)::integer AS osm_level
FROM regexp_split_to_table(:'level_map', '\s+') AS x WHERE x <> '';

-- Best OSM boundary for each unit at the corresponding OSM level:
--   code:    same national code, and the OSM area contains the unit's interior point;
--   overlap: the OSM area covers >= 90% of the unit and the unit covers >= 50% of it, AND the
--            English names agree (or, with no OSM English name, the areas are near-identical).
--            Area alone is not enough: renumbered sangkats (e.g. Sihanoukville) overlap their
--            neighbours. Coastal OSM boundaries include sea, so plain IoU would reject them.
CREATE TEMP TABLE matches ON COMMIT DROP AS
SELECT DISTINCT ON (u.pcode) u.pcode, c.osm_id, c.name, c.name_km, c.name_en, c.official_name,
       c.border_type, c.overlap, CASE WHEN c.code_match THEN 'code' ELSE 'overlap' END AS method
FROM new_units u
JOIN level_map m USING (level)
JOIN LATERAL (
  SELECT o.*,
         (o.code IS NOT NULL AND o.code = u.code
            AND ST_Intersects(o.geom, ST_PointOnSurface(u.geom))) AS code_match,
         i.area / nullif(ST_Area(u.geom), 0) AS covers_unit,
         i.area / nullif(ST_Area(o.geom), 0) AS covers_osm,
         i.area / nullif(ST_Area(u.geom) + ST_Area(o.geom) - i.area, 0) AS overlap
  FROM osm_admin o
  CROSS JOIN LATERAL (SELECT ST_Area(ST_Intersection(u.geom, o.geom)) AS area) i
  WHERE o.admin_level = m.osm_level AND o.geom && u.geom
) c ON true
WHERE c.code_match
   OR (c.covers_unit >= 0.9 AND c.covers_osm >= 0.5
       AND CASE WHEN admin.en_compare_key(c.name_en) <> ''
                THEN similarity(admin.en_compare_key(u.name_en), admin.en_compare_key(c.name_en)) >= 0.4
                ELSE c.overlap >= 0.9 END)
ORDER BY u.pcode, c.code_match DESC, c.overlap DESC;

INSERT INTO admin.sources (id, country, version, url, sha256, license, osm_snapshot, loaded_at)
VALUES (:'source_id', :'country', :'version', :'url', :'sha256', :'license', nullif(:'osm_snapshot', ''), now())
ON CONFLICT (id) DO UPDATE SET country = EXCLUDED.country, version = EXCLUDED.version,
  url = EXCLUDED.url, sha256 = EXCLUDED.sha256, license = EXCLUDED.license,
  osm_snapshot = EXCLUDED.osm_snapshot, loaded_at = EXCLUDED.loaded_at;

DELETE FROM admin.units WHERE source_id = :'source_id';

WITH named AS (
  SELECT u.*, m.osm_id, m.method, m.overlap,
         -- Khmer name: name:km, else `name` when it is written in Khmer.
         coalesce(m.name_km, CASE WHEN m.name ~ '[ក-៿]' THEN m.name END) AS km_raw,
         m.name_en AS osm_en, m.official_name, m.border_type
  FROM new_units u LEFT JOIN matches m USING (pcode)
), typed AS (
  SELECT n.*,
         coalesce(admin.km_prefix_type(n.km_raw), admin.km_prefix_type(n.official_name),
                  admin.en_name_type(n.osm_en),
                  -- Cambodian OSM convention for district boundaries.
                  CASE WHEN n.level = 2 THEN CASE n.border_type WHEN 'district' THEN 'srok'
                                                                  WHEN 'municipality' THEN 'krong' END END
         ) AS osm_type
  FROM named n
)
INSERT INTO admin.units (pcode, country, level, parent_pcode, code, name_en, name_km, name_km_source,
                         unit_type, unit_type_source, osm_relation_id, osm_match, osm_overlap, source_id, geom)
SELECT t.pcode, :'country', t.level, t.parent_pcode, t.code, t.name_en,
       admin.km_base_name(t.km_raw),
       CASE WHEN admin.km_base_name(t.km_raw) IS NOT NULL THEN 'osm' END,
       -- An OSM type only counts if it fits the level.
       CASE WHEN (t.level = 1 AND t.osm_type IN ('capital','province'))
              OR (t.level = 2 AND t.osm_type IN ('khan','krong','srok'))
              OR (t.level = 3 AND t.osm_type IN ('sangkat','khum')) THEN t.osm_type END,
       NULL, t.osm_id, t.method, t.overlap, :'source_id', t.geom
FROM typed t;

UPDATE admin.units SET unit_type_source = 'osm' WHERE source_id = :'source_id' AND unit_type IS NOT NULL;

-- Types fixed by law (Law on Administrative Management, 2008) where OSM gives none:
--   the capital is one unit and the other 24 are provinces; the capital's districts are khans;
--   communes in a khan or krong are sangkats, communes in a srok are khums.
UPDATE admin.units SET unit_type = CASE WHEN pcode = :'capital_pcode' THEN 'capital' ELSE 'province' END,
       unit_type_source = 'rule'
WHERE source_id = :'source_id' AND level = 1 AND unit_type IS NULL AND :'capital_pcode' <> '';
UPDATE admin.units SET unit_type = 'khan', unit_type_source = 'rule'
WHERE source_id = :'source_id' AND level = 2 AND unit_type IS NULL AND parent_pcode = :'capital_pcode';
UPDATE admin.units c SET unit_type = CASE WHEN d.unit_type = 'srok' THEN 'khum' ELSE 'sangkat' END,
       unit_type_source = 'rule'
FROM admin.units d
WHERE c.source_id = :'source_id' AND c.level = 3 AND c.unit_type IS NULL
  AND d.pcode = c.parent_pcode AND d.unit_type IN ('khan', 'krong', 'srok');

TRUNCATE admin.stage_units, admin.stage_osm;

SELECT level,
       count(*) AS units,
       count(name_km) AS with_khmer_name,
       count(*) FILTER (WHERE unit_type_source = 'osm') AS type_from_osm,
       count(*) FILTER (WHERE unit_type_source = 'rule') AS type_from_rule,
       count(*) FILTER (WHERE unit_type IS NULL) AS type_unknown
FROM admin.units WHERE source_id = :'source_id' GROUP BY level ORDER BY level;
