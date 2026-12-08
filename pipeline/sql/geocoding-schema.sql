-- Name index for autocomplete and Khmer substring search, built from Nominatim's placex table.
-- Why: Khmer is written without spaces between words, so Nominatim's word tokens can't match
-- "រតនគិរី" inside "ខេត្តរតនគិរី", and Nominatim doesn't complete an unfinished word. Trigram
-- (pg_trgm) matching works on substrings and does both. Nominatim stays the primary engine.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- The return type of suggest() changed in development; drop so CREATE OR REPLACE can recreate it.
DROP FUNCTION IF EXISTS geocoding.suggest(text, integer, double precision, double precision);
ALTER TABLE IF EXISTS geocoding.places ADD COLUMN IF NOT EXISTS postcode text;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE SCHEMA IF NOT EXISTS geocoding;

-- Comparison form of a name or query: NFC, lower case, no Latin accents, no zero-width
-- characters, Khmer digits as ASCII, punctuation as spaces.
-- Punctuation is an explicit list: [[:punct:]] follows the locale, and glibc counts the Khmer
-- coeng sign (U+17D2, which stacks consonants) as punctuation. The Khmer repetition sign ៗ is kept.
CREATE OR REPLACE FUNCTION geocoding.normalize(t text) RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT btrim(regexp_replace(regexp_replace(
           -- translate() maps by position: digits first; characters past the end are deleted.
           translate(lower(public.unaccent(normalize(coalesce(t, ''), NFC))),
                     U&'០១២៣៤៥៦៧៨៩\200B\200C\200D\FEFF', '0123456789'),
           '[!-/:-@\[-`{-~¡-¿‐-‧‰-⁞　-〃។-៖៘-៚]+', ' ', 'g'),
           '\s+', ' ', 'g'))
$$;

CREATE OR REPLACE FUNCTION geocoding.like_escape(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT replace(replace(replace(t, '\', '\\'), '%', '\%'), '_', '\_')
$$;

CREATE TABLE IF NOT EXISTS geocoding.places (
  place_id bigint PRIMARY KEY, osm_type char(1) NOT NULL, osm_id bigint NOT NULL,
  class text NOT NULL, type text NOT NULL, rank_search smallint NOT NULL, importance real NOT NULL,
  names jsonb NOT NULL, lon double precision NOT NULL, lat double precision NOT NULL,
  parent_place_id bigint,
  postcode text  -- the object's own addr:postcode as tagged (Nominatim's reverse postcode may be borrowed from neighbours)
);
CREATE TABLE IF NOT EXISTS geocoding.place_names (
  place_id bigint NOT NULL, key text NOT NULL, name text NOT NULL, norm text NOT NULL
);
CREATE TABLE IF NOT EXISTS geocoding.index_info (
  id boolean PRIMARY KEY DEFAULT true CHECK (id), built_at timestamptz NOT NULL,
  nominatim_data_updated timestamptz, places integer NOT NULL, names integer NOT NULL
);

-- Ranked suggestions. Score = Nominatim importance + match quality (exact > prefix > substring,
-- plus trigram word similarity for misspellings) + optional proximity to (p_lon, p_lat).
-- Street segments sharing a name and parent are collapsed.
CREATE OR REPLACE FUNCTION geocoding.suggest(p_query text, p_limit integer DEFAULT 5,
                                             p_lon double precision DEFAULT NULL,
                                             p_lat double precision DEFAULT NULL)
RETURNS TABLE (place_id bigint, osm_type char(1), osm_id bigint, class text, type text,
               matched_name text, names jsonb, lon double precision, lat double precision,
               postcode text, score real)
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  WITH q AS (SELECT geocoding.normalize(p_query) AS q),
  cand AS (
    SELECT n.place_id, n.name,
           CASE WHEN n.norm = q.q THEN 0.3
                WHEN n.norm LIKE geocoding.like_escape(q.q) || '%' THEN 0.2
                WHEN n.norm LIKE '%' || geocoding.like_escape(q.q) || '%' THEN 0.1
                ELSE 0 END + 0.2 * word_similarity(q.q, n.norm) AS match
    FROM geocoding.place_names n, q
    WHERE char_length(q.q) >= 2
      AND (n.norm LIKE '%' || geocoding.like_escape(q.q) || '%' OR q.q <% n.norm)
  ), per_place AS (
    SELECT DISTINCT ON (c.place_id) c.place_id, c.name, c.match
    FROM cand c ORDER BY c.place_id, c.match DESC
  ), scored AS (
    SELECT p.place_id, p.osm_type, p.osm_id, p.class, p.type, pp.name AS matched_name, p.names,
           p.lon, p.lat, p.parent_place_id, p.postcode,
           (p.importance + pp.match
             + CASE WHEN p_lon IS NULL OR p_lat IS NULL THEN 0
                    ELSE 0.15 * exp(-ST_Distance(ST_MakePoint(p.lon, p.lat)::geography,
                                                 ST_MakePoint(p_lon, p_lat)::geography) / 20000) END
           )::real AS score
    FROM per_place pp JOIN geocoding.places p USING (place_id)
  ), deduped AS (
    SELECT DISTINCT ON (lower(s.matched_name), s.class, s.type, s.parent_place_id) s.*
    FROM scored s ORDER BY lower(s.matched_name), s.class, s.type, s.parent_place_id, s.score DESC
  )
  SELECT d.place_id, d.osm_type, d.osm_id, d.class, d.type, d.matched_name, d.names, d.lon, d.lat,
         d.postcode, d.score
  FROM deduped d ORDER BY d.score DESC LIMIT p_limit
$$;
