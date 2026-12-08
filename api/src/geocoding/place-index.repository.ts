import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';

import { LatLon } from '../common/geo';
import { PG_POOL } from '../common/infra';
import { AdminLookupRow } from './normalizer/address-normalizer';
import { OsmType, PlaceCandidate } from './providers/geocoding.provider';

/** Same tolerance as the golden check: waterfront points just outside the simplified official polygons. */
export const ADMIN_TOLERANCE_M = 250;

export type Province = AdminLookupRow & { bbox: [number, number, number, number] };

/**
 * The app database built by the pipeline (Phase 3): the name index (geocoding.suggest) and the
 * official admin boundaries (admin.lookup, COD-AB matched to OSM).
 */
@Injectable()
export class PlaceIndexRepository {
  private provinceList?: Promise<Province[]>;

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** Official provinces with their extents (static between pipeline runs; loaded once per process). */
  provinces(): Promise<Province[]> {
    this.provinceList ??= this.pool
      .query(
        `SELECT pcode, code, name_en, name_km, unit_type, source_id,
                ST_XMin(geom) AS x1, ST_YMin(geom) AS y1, ST_XMax(geom) AS x2, ST_YMax(geom) AS y2
         FROM admin.units WHERE level = 1`
      )
      .then(r =>
        r.rows.map(({ x1, y1, x2, y2, ...u }) => ({ ...u, level: 1, distance_m: 0, bbox: [x1, y1, x2, y2] as [number, number, number, number] }))
      )
      .catch(err => {
        this.provinceList = undefined;
        throw err;
      });
    return this.provinceList;
  }

  /** Name-index suggestions: substring and fuzzy matches, Khmer included. */
  async suggest(query: string, limit: number, near?: LatLon): Promise<(PlaceCandidate & { score: number; postcode: string | null })[]> {
    const { rows } = await this.pool.query<{
      osm_type: OsmType;
      osm_id: string;
      class: string;
      type: string;
      matched_name: string;
      names: Record<string, string>;
      lon: number;
      lat: number;
      postcode: string | null;
      score: number;
    }>(
      'SELECT osm_type, osm_id, class, type, matched_name, names, lon, lat, postcode, score FROM geocoding.suggest($1, $2, $3, $4)',
      [query, limit, near?.lon ?? null, near?.lat ?? null]
    );
    return rows.map(r => ({
      osmType: r.osm_type,
      osmId: Number(r.osm_id),
      names: r.names,
      category: r.class,
      type: r.type,
      lat: r.lat,
      lon: r.lon,
      source: 'name-index' as const,
      matchedName: r.matched_name,
      score: r.score,
      postcode: r.postcode
    }));
  }

  /** admin.lookup for many points in one round trip; result[i] holds the rows for points[i]. */
  async adminLookup(points: LatLon[], toleranceM = ADMIN_TOLERANCE_M): Promise<AdminLookupRow[][]> {
    if (!points.length) return [];
    const { rows } = await this.pool.query<AdminLookupRow & { i: number }>(
      `SELECT p.i, l.level, l.pcode, l.code, l.name_en, l.name_km, l.unit_type, l.source_id, l.distance_m
       FROM unnest($1::float8[], $2::float8[]) WITH ORDINALITY AS p(lon, lat, i)
       CROSS JOIN LATERAL admin.lookup(p.lon, p.lat, $3) l
       ORDER BY p.i, l.level`,
      [points.map(p => p.lon), points.map(p => p.lat), toleranceM]
    );
    const out: AdminLookupRow[][] = points.map(() => []);
    for (const { i, ...row } of rows) out[Number(i) - 1].push({ ...row, level: Number(row.level), distance_m: Number(row.distance_m) });
    return out;
  }

  /**
   * For OSM admin boundaries matched to an official unit: a point inside that unit, when the
   * engine's point for the boundary is not inside it (e.g. Kep's OSM centroid lies at sea).
   */
  async unitPointsForRelations(items: { osmId: number; lat: number; lon: number }[]): Promise<Map<number, LatLon>> {
    const out = new Map<number, LatLon>();
    if (!items.length) return out;
    const { rows } = await this.pool.query<{ osm_id: string; lon: number; lat: number }>(
      `SELECT i.osm_id, ST_X(s.p) AS lon, ST_Y(s.p) AS lat
       FROM unnest($1::bigint[], $2::float8[], $3::float8[]) AS i(osm_id, lon, lat)
       JOIN LATERAL (SELECT u.geom FROM admin.units u WHERE u.osm_relation_id = i.osm_id ORDER BY u.level DESC LIMIT 1) u ON true
       CROSS JOIN LATERAL (SELECT ST_PointOnSurface(u.geom) AS p) s
       WHERE NOT ST_Intersects(u.geom, ST_SetSRID(ST_MakePoint(i.lon, i.lat), 4326))`,
      [items.map(i => i.osmId), items.map(i => i.lon), items.map(i => i.lat)]
    );
    for (const r of rows) out.set(Number(r.osm_id), { lon: r.lon, lat: r.lat });
    return out;
  }

  async indexInfo(): Promise<{ builtAt: string; nominatimDataUpdated: string | null; places: number } | null> {
    const { rows } = await this.pool.query<{ built_at: Date; nominatim_data_updated: Date | null; places: number }>(
      'SELECT built_at, nominatim_data_updated, places FROM geocoding.index_info'
    );
    const r = rows[0];
    return r ? { builtAt: r.built_at.toISOString(), nominatimDataUpdated: r.nominatim_data_updated?.toISOString() ?? null, places: r.places } : null;
  }
}
