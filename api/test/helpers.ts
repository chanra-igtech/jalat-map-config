import { readFileSync } from 'fs';
import { join } from 'path';

import { Manifest } from '../src/common/infra';
import { Upstream } from '../src/common/upstream';

export const fixture = <T = any>(name: string): T => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));

/** A fetch that answers from a list of [match, status, body]; records the URLs and bodies it saw. */
export function fakeFetch(routes: [RegExp, number, unknown][]) {
  const calls: { url: string; body?: unknown }[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const hit = routes.find(([re]) => re.test(url));
    if (!hit) throw new Error(`unexpected request ${url}`);
    const [, status, body] = hit;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

export const upstream = (name: string, routes: [RegExp, number, unknown][]) => {
  const f = fakeFetch(routes);
  return { http: new Upstream(name, `http://${name}`, { timeoutMs: 1000, fetchImpl: f.impl }), calls: f.calls };
};

/** CacheService stand-in: always computes. */
export const noCache = { wrap: async <T>(_ns: string, _k: string, _ttl: number, f: () => Promise<T>) => [await f(), false] as [T, boolean] } as any;

export const MANIFEST: Manifest = {
  version: '2026-12-07-5',
  region: 'cambodia',
  region_name: 'Cambodia',
  published_at: '2026-12-08T12:00:00Z',
  previous_version: '2026-12-07-4',
  osm_replication_timestamp: '2026-12-07T21:21:35Z',
  tiles: {
    bounds: [101.85222, 8.85809, 107.63973, 14.71875],
    center: [104.74598, 11.78842, 6],
    minzoom: 0,
    maxzoom: 14,
    languages: ['km', 'en'],
    vector_layers: ['place', 'transportation'],
    tile_count: 73630,
    bytes: 65687552
  },
  routing: {
    tool: 'valhalla',
    tool_version: '3.9.3',
    profiles: {
      car: { costing: 'auto', costing_options: {}, eta_factor: 1 },
      motorcycle: { costing: 'motorcycle', costing_options: { exclude_tolls: true }, eta_factor: 1.2 }
    }
  }
};
export const fakeDataset = (m: Manifest = MANIFEST) => ({ manifest: async () => m }) as any;
