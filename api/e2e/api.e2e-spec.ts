/**
 * End-to-end tests against the running stack, through the public edge (nginx → gateway → engines).
 *
 *   E2E_BASE_URL   edge            (default http://localhost:8080)
 *   E2E_ADMIN_URL  admin service   (default http://localhost:3101)
 *   ADMIN_TOKEN    admin bearer token (required; from deploy/.env)
 *   E2E_SWAGGER_USER / E2E_SWAGGER_PASSWORD   when the docs are behind basic auth (production)
 *
 * Creates its own API keys and revokes them at the end.
 */
import request from 'supertest';

const EDGE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const ADMIN = process.env.E2E_ADMIN_URL ?? 'http://localhost:3101';
const TOKEN = process.env.ADMIN_TOKEN ?? '';

const PHNOM_PENH = { lat: 11.5564, lon: 104.916 };
const SIEM_REAP = { lat: 13.3633, lon: 103.8564 };
const SIHANOUKVILLE = { lat: 10.6276, lon: 103.5221 };

const created: string[] = [];
let full = '';
let geocodingOnly = '';
let limited = '';

async function createKey(body: Record<string, unknown>): Promise<string> {
  const r = await request(ADMIN).post('/admin/v1/api-keys').set('Authorization', `Bearer ${TOKEN}`).send(body);
  expect(r.status).toBe(201);
  created.push(r.body.data.id);
  return r.body.data.key;
}

const api = () => request(EDGE);
const get = (path: string, key = full) => api().get(`/api/v1${path}`).set('x-api-key', key);
const post = (path: string, body: object, key = full) => api().post(`/api/v1${path}`).set('x-api-key', key).send(body);

beforeAll(async () => {
  if (!TOKEN) throw new Error('set ADMIN_TOKEN (deploy/.env) to run the e2e tests');
  full = await createKey({ name: 'e2e full', scopes: ['map', 'geocoding', 'routing', 'optimization'], rateLimitPerMinute: 10000 });
  geocodingOnly = await createKey({ name: 'e2e geocoding', scopes: ['geocoding'] });
  limited = await createKey({ name: 'e2e limited', scopes: ['map'], rateLimitPerMinute: 3 });
});

afterAll(async () => {
  for (const id of created) await request(ADMIN).delete(`/admin/v1/api-keys/${id}`).set('Authorization', `Bearer ${TOKEN}`);
});

describe('Swagger', () => {
  it('documents the 8 endpoints, each with a response example', async () => {
    const docs = api().get('/api/docs-json');
    if (process.env.E2E_SWAGGER_USER) {
      expect((await api().get('/api/docs-json')).status).toBe(401); // protected
      docs.auth(process.env.E2E_SWAGGER_USER, process.env.E2E_SWAGGER_PASSWORD ?? '');
    }
    const r = await docs;
    expect(r.status).toBe(200);
    const ops = Object.entries(r.body.paths as Record<string, Record<string, any>>).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, op]) => ({ path, method, op }))
    );
    const expected = [
      'get /api/v1/map/styles',
      'get /api/v1/map/metadata',
      'get /api/v1/geocoding/search',
      'get /api/v1/geocoding/reverse',
      'get /api/v1/geocoding/autocomplete',
      'post /api/v1/routing/route',
      'post /api/v1/routing/matrix',
      'post /api/v1/routing/optimize'
    ];
    expect(ops.map(o => `${o.method} ${o.path}`).sort()).toEqual(expected.sort());
    for (const { op } of ops) {
      const example = op.responses['200'].content['application/json'].schema.example;
      expect(example.data).toBeDefined();
      expect(JSON.stringify(example.data)).not.toBe('{}');
      expect(op.security).toEqual([{ 'api-key': [] }]);
    }
  });
});

describe('map', () => {
  it('styles, filtered by language', async () => {
    const r = await get('/map/styles?language=km');
    expect(r.status).toBe(200);
    const ids: string[] = r.body.data.map((s: any) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['osm-bright-km', 'positron-km']));
    expect(ids.every((id) => id.endsWith('-km'))).toBe(true);
  });

  it('metadata of the active dataset, matching the admin view', async () => {
    const r = await get('/map/metadata');
    expect(r.body.data).toMatchObject({ region: 'cambodia', routing: { profiles: ['car', 'motorcycle'] } });
    const admin = await request(ADMIN).get('/admin/v1/datasets').set('Authorization', `Bearer ${TOKEN}`);
    expect(r.body.data.datasetVersion).toBe(admin.body.data.active);
    expect(r.body.meta.datasetVersion).toBe(admin.body.data.active);
  });
});

describe('geocoding', () => {
  it('search in English: Central Market with official admin units and sources', async () => {
    const r = await get('/geocoding/search?q=Central%20Market&limit=3');
    const top = r.body.data[0];
    expect(top.id).toBe('W377373297');
    expect(top.names.km).toBe('ផ្សារធំថ្មី');
    expect(top.address.district).toMatchObject({ pcode: 'KHM.012.002', type: 'khan' });
    expect(top.address.province.code).toBe(12);
    expect(top.sources).toMatchObject({ commune: 'cod-ab', district: 'cod-ab', province: 'cod-ab' });
    expect(top.address.postalCode).toBeNull(); // Nominatim calculates 120201; not the object's own tag
  });

  it('search in Khmer finds the same place, with a Khmer address', async () => {
    const r = await get(`/geocoding/search?q=${encodeURIComponent('ផ្សារធំថ្មី')}&lang=km&limit=3`);
    expect(r.body.data[0].id).toBe('W377373297');
    expect(r.body.data[0].address.formatted).toContain('ខណ្ឌដូនពេញ');
  });

  it('Khmer province name without its prefix ranks the province first', async () => {
    const r = await get(`/geocoding/search?q=${encodeURIComponent('រតនគិរី')}&lang=km`);
    expect(r.body.data[0]).toMatchObject({ category: 'boundary', type: 'administrative' });
    expect(r.body.data[0].address.province.code).toBe(16);
  });

  it('province filter', async () => {
    const r = await get('/geocoding/search?q=market&province=Siem%20Reap&limit=5');
    expect(r.body.data.length).toBeGreaterThan(0);
    for (const p of r.body.data) expect(p.address.province.code).toBe(17);
  });

  it('second identical search is served from the cache', async () => {
    const path = '/geocoding/search?q=Wat%20Phnom&limit=2';
    await get(path);
    const r = await get(path);
    expect(r.body.meta.cached).toBe(true);
  });

  it('autocomplete completes unfinished words', async () => {
    const r = await get('/geocoding/autocomplete?q=Battamb&limit=3');
    expect(r.body.data[0].name).toBe('Battambang');
    expect(r.body.data[0].address.province.code).toBe(2);
  });

  it('reverse: admin units of the point, street from the nearest object', async () => {
    const r = await get('/geocoding/reverse?lat=11.5696&lon=104.9211');
    const d = r.body.data;
    expect(d.address.province.code).toBe(12);
    expect(d.address.commune).not.toBeNull();
    expect(d.place.distanceM).toBeLessThan(500);
  });

  it('reverse outside Cambodia → 422 OUT_OF_COVERAGE', async () => {
    const r = await get('/geocoding/reverse?lat=13.75&lon=100.5');
    expect(r.status).toBe(422);
    expect(r.body.errorCode).toBe('OUT_OF_COVERAGE');
  });
});

describe('routing', () => {
  it.each(['car', 'motorcycle'])('Phnom Penh → Siem Reap ≈ 315 km ±10%% (%s)', async profile => {
    const r = await post('/routing/route', { profile, stops: [PHNOM_PENH, SIEM_REAP], instructions: false });
    expect(r.status).toBe(200);
    expect(r.body.data.distanceM).toBeGreaterThan(283_500);
    expect(r.body.data.distanceM).toBeLessThan(346_500);
  });

  it('motorcycle is longer than car to Sihanoukville (keeps off the toll expressway)', async () => {
    const [car, moto] = await Promise.all(
      ['car', 'motorcycle'].map(profile => post('/routing/route', { profile, stops: [PHNOM_PENH, SIHANOUKVILLE], instructions: false }))
    );
    expect(moto.body.data.distanceM).toBeGreaterThan(car.body.data.distanceM + 5000);
  });

  it('driver → pickup → stops with GeoJSON, steps and the Khmer-language warning', async () => {
    const r = await post('/routing/route', {
      profile: 'motorcycle',
      driverLocation: PHNOM_PENH,
      pickup: { lat: 11.5696, lon: 104.9211 },
      stops: [{ lat: 11.55, lon: 104.9282, id: 'JLT-1' }],
      geometryFormat: 'geojson',
      language: 'km'
    });
    const d = r.body.data;
    expect(d.waypoints.map((w: any) => w.role)).toEqual(['driver', 'pickup', 'stop']);
    expect(d.legs).toHaveLength(2);
    expect(d.legs[0].steps.length).toBeGreaterThan(0);
    expect(d.geometry.value.type).toBe('LineString');
    expect(d.geometry.value.coordinates.length).toBeGreaterThan(10);
    expect(r.body.meta.warnings[0]).toMatch(/English only/);
  });

  it('matrix 10×10 per profile', async () => {
    const pts = Array.from({ length: 10 }, (_, i) => ({ lat: 11.53 + i * 0.006, lon: 104.87 + ((i * 7) % 10) * 0.005 }));
    for (const profile of ['car', 'motorcycle']) {
      const t0 = Date.now();
      const r = await post('/routing/matrix', { profile, sources: pts, destinations: pts });
      expect(r.status).toBe(200);
      expect(r.body.data.distancesM).toHaveLength(10);
      expect(r.body.data.durationsS.flat().every((v: number | null) => v !== null)).toBe(true);
      expect(Date.now() - t0).toBeLessThan(2000); // end to end through the edge; the engine gate is 500 ms
    }
  });

  it('optimize: 1 pickup + 15 drops → every parcel delivered after its pickup, open route', async () => {
    const pickup = { lat: 11.5696, lon: 104.9211 };
    const drops = Array.from({ length: 15 }, (_, i) => ({ lat: 11.53 + (i % 5) * 0.012, lon: 104.87 + Math.floor(i / 5) * 0.025 }));
    const r = await post('/routing/optimize', {
      profile: 'motorcycle',
      vehicle: { start: PHNOM_PENH },
      shipments: drops.map((d, i) => ({ id: `JLT-${i}`, pickup: { location: pickup, serviceS: 30 }, delivery: { location: d, serviceS: 120 } }))
    });
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.unassigned).toEqual([]);
    const picked = new Set<string>();
    for (const s of d.stops) {
      if (s.type === 'pickup') picked.add(s.id);
      if (s.type === 'delivery') expect(picked.has(s.id)).toBe(true);
    }
    expect(d.stops.filter((s: any) => s.type === 'delivery')).toHaveLength(15);
    const arrivals = d.stops.map((s: any) => s.arrivalS);
    expect([...arrivals].sort((a, b) => a - b)).toEqual(arrivals);
    expect(d.route.distanceM).toBeGreaterThan(0);
    expect(d.summary.serviceS).toBe(15 * 30 + 15 * 120);
  });

  it('no road connection → 422', async () => {
    // Open sea in the Gulf of Thailand, inside the dataset's bounds.
    const r = await post('/routing/route', { profile: 'car', stops: [PHNOM_PENH, { lat: 9.3, lon: 102.6 }] });
    expect(r.status).toBe(422);
    expect(['NO_ROUTE', 'LOCATION_NOT_ROUTABLE']).toContain(r.body.errorCode);
  });
});

describe('errors, keys and limits', () => {
  it('no key → 401; envelope with request id echoed through the edge', async () => {
    const r = await api().get('/api/v1/map/metadata').set('x-request-id', 'e2e-req-1');
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ statusCode: 401, errorCode: 'UNAUTHORIZED', requestId: 'e2e-req-1' });
    expect(r.headers['x-request-id']).toBe('e2e-req-1');
  });

  it('missing scope → 403', async () => {
    const r = await post('/routing/route', { profile: 'car', stops: [PHNOM_PENH, SIEM_REAP] }, geocodingOnly);
    expect(r.status).toBe(403);
    expect(r.body.errorCode).toBe('SCOPE_MISSING');
  });

  it('invalid input → 422 with field details', async () => {
    const r = await post('/routing/route', { profile: 'bicycle', stops: [{ lat: 200, lon: 104 }] });
    expect(r.status).toBe(422);
    expect(r.body.details.map((d: any) => d.field)).toEqual(expect.arrayContaining(['profile', 'stops.0.lat']));
  });

  it("per-key limit → 429 after the key's requests per minute", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await get('/map/styles', limited)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('revocation takes effect at once', async () => {
    const key = await createKey({ name: 'e2e revoke', scopes: ['map'] });
    expect((await get('/map/styles', key)).status).toBe(200);
    await request(ADMIN).delete(`/admin/v1/api-keys/${created[created.length - 1]}`).set('Authorization', `Bearer ${TOKEN}`);
    const r = await get('/map/styles', key);
    expect(r.status).toBe(401);
    expect(r.body.errorCode).toBe('INVALID_API_KEY');
  });

  it('internal endpoints are not served by the edge', async () => {
    const metrics = await api().get('/metrics');
    expect(metrics.text).not.toContain('http_request_duration_seconds');
    const admin = await api().get('/admin/v1/api-keys');
    expect(admin.text).not.toContain('jmk_');
  });
});

describe('admin service', () => {
  it('needs the admin token', async () => {
    expect((await request(ADMIN).get('/admin/v1/api-keys')).status).toBe(401);
    expect((await request(ADMIN).get('/admin/v1/api-keys').set('Authorization', 'Bearer wrong')).status).toBe(401);
  });

  it('never returns keys or hashes in lists', async () => {
    const r = await request(ADMIN).get('/admin/v1/api-keys').set('Authorization', `Bearer ${TOKEN}`);
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/key_hash|"key":/);
    expect(r.body.data.find((k: any) => k.name === 'e2e full').prefix).toMatch(/^jmk_/);
  });

  it('datasets and pipeline history', async () => {
    const d = await request(ADMIN).get('/admin/v1/datasets').set('Authorization', `Bearer ${TOKEN}`);
    expect(d.body.data.versions.find((v: any) => v.active)?.validationPassed).toBe(true);
    const h = await request(ADMIN).get('/admin/v1/pipeline/history?limit=5').set('Authorization', `Bearer ${TOKEN}`);
    expect(h.body.data[0]).toHaveProperty('action');
  });

  it('API health through the edge: every dependency up', async () => {
    const r = await api().get('/healthz/api');
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.info).sort()).toEqual(['database', 'dataset', 'martin', 'nominatim', 'redis', 'valhalla', 'vroom']);
  });
});
