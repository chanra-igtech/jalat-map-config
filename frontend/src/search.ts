import type { GeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import type { LngLat } from "./geo";

export interface SearchResult {
  id: string;
  name: string;
  nameKm?: string;
  nameEn?: string;
  /** e.g. "city", "village", "restaurant", "primary road" */
  kind: string;
  position: LngLat;
}

export interface GeocodingProvider {
  /** Shown under the search box, so users know what the search covers. */
  readonly description: string;
  search(query: string, signal?: AbortSignal): Promise<SearchResult[]>;
}

const KHMER_DIGITS = /[០-៩]/g;
const ZERO_WIDTH = /[​-‍﻿]/g;

/**
 * Normalize a name or query for matching:
 *  - Unicode NFC, lower case
 *  - drop zero-width spaces, which Khmer text often uses as invisible word breaks
 *  - Khmer digits ០–៩ → 0–9
 *  - strip accents from Latin letters only. Khmer vowel signs are combining marks too,
 *    and removing them would change the word.
 *  - collapse whitespace
 */
export function normalizeName(text: string): string {
  return text
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .replace(ZERO_WIDTH, "")
    .replace(KHMER_DIGITS, (d) => String(d.charCodeAt(0) - 0x17e0))
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Lower is better: 0 exact, 1 prefix, 2 word prefix, 3 substring; null = no match. */
export function matchScore(name: string, query: string): number | null {
  const n = normalizeName(name);
  const q = normalizeName(query);
  if (!q || !n) return null;
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.split(" ").some((w) => w.startsWith(q))) return 2;
  return n.includes(q) ? 3 : null;
}

const LAYER_WEIGHT: Record<string, number> = { place: 0, poi: 1, transportation_name: 2 };
const PLACE_CLASS_WEIGHT: Record<string, number> = {
  city: 0, town: 1, suburb: 2, village: 3, quarter: 4, neighbourhood: 5, hamlet: 6, isolated_dwelling: 7,
};

/**
 * Searches the names in the vector tiles currently loaded on the map: places, POIs and
 * street names. It only finds what is in the loaded area, so it stands in for the
 * Nominatim-backed geocoder until Phase 3.
 */
export class VisibleMapSearch implements GeocodingProvider {
  readonly description = "Searching the visible map area. Full geocoding comes with Nominatim (Phase 3).";

  constructor(private readonly map: MapLibreMap, private readonly limit = 10) {}

  async search(query: string): Promise<SearchResult[]> {
    if (normalizeName(query).length < 2) return [];
    const scored = new Map<string, { result: SearchResult; score: number }>();
    for (const sourceLayer of Object.keys(LAYER_WEIGHT)) {
      for (const f of this.map.querySourceFeatures("openmaptiles", { sourceLayer })) {
        const result = toResult(f, sourceLayer);
        if (!result) continue;
        const names = [result.name, result.nameKm, result.nameEn].filter((v): v is string => !!v);
        const best = Math.min(...names.map((n) => matchScore(n, query) ?? Infinity));
        if (!Number.isFinite(best)) continue;
        const score =
          best * 100 + LAYER_WEIGHT[sourceLayer] * 10 + (PLACE_CLASS_WEIGHT[result.kind] ?? 8);
        // The same feature appears once per tile it touches; keep one entry per name and area.
        const key = `${normalizeName(result.name)}|${result.position.map((c) => c.toFixed(2)).join(",")}`;
        const prev = scored.get(key);
        if (!prev || score < prev.score) scored.set(key, { result, score });
      }
    }
    return [...scored.values()]
      .sort((a, b) => a.score - b.score || a.result.name.localeCompare(b.result.name))
      .slice(0, this.limit)
      .map((s) => s.result);
  }
}

function toResult(f: GeoJSONFeature, sourceLayer: string): SearchResult | null {
  const p = f.properties ?? {};
  const name = (p["name"] ?? p["name:latin"]) as string | undefined;
  if (!name) return null;
  const position = representativePoint(f.geometry);
  if (!position) return null;
  const kind = String(p["class"] ?? p["subclass"] ?? sourceLayer).replaceAll("_", " ");
  return {
    id: `${sourceLayer}:${f.id ?? name}:${position.join(",")}`,
    name,
    nameKm: p["name:km"] as string | undefined,
    nameEn: (p["name:en"] ?? p["name:latin"]) as string | undefined,
    kind: sourceLayer === "transportation_name" ? `${kind} road` : kind,
    position,
  };
}

function representativePoint(g: GeoJSON.Geometry): LngLat | null {
  switch (g.type) {
    case "Point":
      return g.coordinates as LngLat;
    case "MultiPoint":
    case "LineString":
      return g.coordinates[Math.floor(g.coordinates.length / 2)] as LngLat;
    case "MultiLineString":
      return representativePoint({ type: "LineString", coordinates: g.coordinates[0] });
    case "Polygon":
      return g.coordinates[0][0] as LngLat;
    default:
      return null;
  }
}
