import { OwnAddressTags } from '../normalizer/address-normalizer';

export type OsmType = 'N' | 'W' | 'R';

/** A place found by a geocoding engine, before address normalisation. */
export interface PlaceCandidate {
  osmType: OsmType;
  osmId: number;
  /** OSM name tags: name, name:km, name:en, … */
  names: Record<string, string>;
  category: string;
  type: string;
  lat: number;
  lon: number;
  source: 'nominatim' | 'name-index';
  /** The engine's own address breakdown (street and village are read from it). */
  engineAddress?: Record<string, string> | null;
  /** Name-index results: the name that matched the query. */
  matchedName?: string;
}

export interface SearchOptions {
  lang: 'km' | 'en';
  limit: number;
  countryCodes: string;
  /** [minLon, minLat, maxLon, maxLat] */
  viewbox?: [number, number, number, number];
  /** true: only results inside viewbox; false: viewbox only biases ranking. */
  bounded?: boolean;
}

/** Engine-independent geocoding interface (implemented by NominatimAdapter). */
export interface GeocodingProvider {
  search(query: string, opts: SearchOptions): Promise<PlaceCandidate[]>;
  reverse(lat: number, lon: number, lang: 'km' | 'en'): Promise<PlaceCandidate | null>;
  /** Engine address breakdown for known objects (e.g. name-index results). */
  lookup(ids: { osmType: OsmType; osmId: number }[], lang: 'km' | 'en'): Promise<PlaceCandidate[]>;
  /** The object's own addr:* tags, or null if the engine does not know the object. */
  ownAddressTags(osmType: OsmType, osmId: number): Promise<OwnAddressTags | null>;
  status(): Promise<{ ok: boolean; dataUpdated?: string; detail?: string }>;
}

export const GEOCODING_PROVIDER = Symbol('GEOCODING_PROVIDER');
