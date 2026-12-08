import { Upstream, UpstreamHttpError } from '../../common/upstream';
import { OwnAddressTags } from '../normalizer/address-normalizer';
import { GeocodingProvider, OsmType, PlaceCandidate, SearchOptions } from './geocoding.provider';

/** Nominatim jsonv2 place (search, reverse, lookup). */
export interface NominatimPlace {
  osm_type: 'node' | 'way' | 'relation';
  osm_id: number;
  lat: string;
  lon: string;
  category: string;
  type: string;
  name?: string;
  display_name?: string;
  namedetails?: Record<string, string> | null;
  address?: Record<string, string>;
}

const OSM_TYPE: Record<string, OsmType> = { node: 'N', way: 'W', relation: 'R' };

export function toCandidate(p: NominatimPlace): PlaceCandidate | null {
  const osmType = OSM_TYPE[p.osm_type];
  if (!osmType) return null; // e.g. Nominatim's postcode or interpolation pseudo-objects
  const names = { ...(p.namedetails ?? {}) };
  if (!names['name'] && p.name) names['name'] = p.name;
  return {
    osmType,
    osmId: Number(p.osm_id),
    names,
    category: p.category,
    type: p.type,
    lat: Number(p.lat),
    lon: Number(p.lon),
    source: 'nominatim',
    engineAddress: p.address ?? null
  };
}

const COMMON = { format: 'jsonv2', addressdetails: 1, namedetails: 1 };

export class NominatimAdapter implements GeocodingProvider {
  constructor(private readonly http: Upstream) {}

  async search(query: string, opts: SearchOptions): Promise<PlaceCandidate[]> {
    const v = opts.viewbox;
    const results = await this.http.get<NominatimPlace[]>('/search', {
      ...COMMON,
      q: query,
      limit: Math.min(opts.limit, 40),
      countrycodes: opts.countryCodes,
      'accept-language': opts.lang,
      viewbox: v ? `${v[0]},${v[3]},${v[2]},${v[1]}` : undefined,
      bounded: v ? (opts.bounded ? 1 : 0) : undefined
    });
    return results.map(toCandidate).filter((c): c is PlaceCandidate => c !== null);
  }

  async reverse(lat: number, lon: number, lang: 'km' | 'en'): Promise<PlaceCandidate | null> {
    const r = await this.http.get<NominatimPlace | { error: string }>('/reverse', {
      ...COMMON,
      lat,
      lon,
      zoom: 18,
      'accept-language': lang
    });
    return 'error' in r ? null : toCandidate(r);
  }

  async lookup(ids: { osmType: OsmType; osmId: number }[], lang: 'km' | 'en'): Promise<PlaceCandidate[]> {
    if (!ids.length) return [];
    const results = await this.http.get<NominatimPlace[]>('/lookup', {
      ...COMMON,
      osm_ids: ids.map(i => `${i.osmType}${i.osmId}`).join(','),
      'accept-language': lang
    });
    return results.map(toCandidate).filter((c): c is PlaceCandidate => c !== null);
  }

  async ownAddressTags(osmType: OsmType, osmId: number): Promise<OwnAddressTags | null> {
    try {
      const d = await this.http.get<{ addresstags?: Record<string, string>; housenumber?: string | null }>('/details', {
        osmtype: osmType,
        osmid: osmId,
        format: 'json'
      });
      const tags = d.addresstags ?? {};
      return {
        housenumber: d.housenumber ?? tags['housenumber'] ?? null,
        street: tags['street'] ?? null,
        postcode: tags['postcode'] ?? null
      };
    } catch (e) {
      if (e instanceof UpstreamHttpError && (e.status === 404 || e.status === 400)) return null;
      throw e;
    }
  }

  async status(): Promise<{ ok: boolean; dataUpdated?: string; detail?: string }> {
    const s = await this.http.get<{ status: number; message: string; data_updated?: string }>('/status', { format: 'json' }, 3000);
    return { ok: s.status === 0, dataUpdated: s.data_updated, detail: s.message };
  }
}
