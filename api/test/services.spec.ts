import { GeocodingService, matchesProvince } from '../src/geocoding/geocoding.service';
import { AdminLookupRow } from '../src/geocoding/normalizer/address-normalizer';
import { GeocodingProvider, PlaceCandidate } from '../src/geocoding/providers/geocoding.provider';
import { EngineRoute, OptimizationProvider, RoutingProvider } from '../src/routing/providers/routing.provider';
import { RoutingService } from '../src/routing/routing.service';
import { MANIFEST, fakeDataset, noCache } from './helpers';

const config = { GEOCODER_COUNTRY_CODES: 'kh' } as any;
const PROVINCE = (code: number, pcode: string, en: string, km: string): AdminLookupRow => ({
  level: 1, pcode, code, name_en: en, name_km: km, unit_type: 'province', source_id: 'cod-ab', distance_m: 0
});
const RATANAKIRI = PROVINCE(16, 'KHM.016', 'Ratanak Kiri', 'រតនគិរី');
const PHNOM_PENH = { ...PROVINCE(12, 'KHM.012', 'Phnom Penh', 'ភ្នំពេញ'), unit_type: 'capital' as const };

const cand = (over: Partial<PlaceCandidate>): PlaceCandidate => ({
  osmType: 'N', osmId: 1, names: { name: 'x' }, category: 'amenity', type: 'cafe', lat: 11.5, lon: 104.9, source: 'nominatim', engineAddress: {}, ...over
});

function geocoder(engineResults: PlaceCandidate[], indexResults: PlaceCandidate[], admin: (c: { lat: number }) => AdminLookupRow[], moved = new Map()) {
  const engine: GeocodingProvider = {
    search: jest.fn(async () => engineResults),
    reverse: jest.fn(),
    lookup: jest.fn(async () => []),
    ownAddressTags: jest.fn(async () => ({ housenumber: null, street: null, postcode: null })),
    status: jest.fn()
  };
  const index = {
    suggest: jest.fn(async () => indexResults),
    adminLookup: jest.fn(async (pts: { lat: number }[]) => pts.map(admin)),
    unitPointsForRelations: jest.fn(async () => moved),
    provinces: jest.fn(async () => [
      { ...PHNOM_PENH, bbox: [104.7, 11.4, 105.1, 11.8] },
      { ...RATANAKIRI, bbox: [106.5, 13.2, 107.7, 14.7] }
    ])
  } as any;
  return { svc: new GeocodingService(engine, index, noCache, fakeDataset(), config), engine, index };
}

describe('GeocodingService.search', () => {
  it('Khmer query: matching official admin units from the name index come before Nominatim', async () => {
    const restaurant = cand({ osmId: 10, names: { name: 'រតនគិរី' }, lat: 11.56 });
    const province = cand({ osmType: 'R', osmId: 20, names: { name: 'ខេត្តរតនគិរី' }, category: 'boundary', type: 'administrative', source: 'name-index', engineAddress: undefined, lat: 13.7 });
    const { svc } = geocoder([restaurant], [province], c => (c.lat > 13 ? [RATANAKIRI] : [PHNOM_PENH]));
    const r = await svc.search({ q: 'រតនគិរី', lang: 'km', limit: 5 } as any);
    expect(r.data.map(d => d.id)).toEqual(['R20', 'N10']);
    expect(r.data[0].address.province?.name).toBe('រតនគិរី');
  });

  it('Latin query: Nominatim first, then index results not already present', async () => {
    const a = cand({ osmId: 1 });
    const b = cand({ osmId: 2, source: 'name-index', engineAddress: undefined });
    const { svc } = geocoder([a], [cand({ osmId: 1, source: 'name-index' }), b], () => [PHNOM_PENH]);
    const r = await svc.search({ q: 'cafe', lang: 'en', limit: 5 } as any);
    expect(r.data.map(d => [d.id, d.source])).toEqual([['N1', 'nominatim'], ['N2', 'name-index']]);
  });

  it('moves an admin boundary whose point lies outside its official unit (Kep) inside it', async () => {
    const kep = cand({ osmType: 'R', osmId: 30, category: 'boundary', type: 'administrative', lat: 10.4, lon: 104.2 });
    const moved = new Map([[30, { lat: 10.5179, lon: 104.3513 }]]);
    const { svc } = geocoder([kep], [], c => (c.lat > 10.45 ? [PROVINCE(23, 'KHM.023', 'Kep', 'កែប')] : []), moved);
    const [r] = (await svc.search({ q: 'Kep', lang: 'en', limit: 1 } as any)).data;
    expect([r.lat, r.lon]).toEqual([10.5179, 104.3513]);
    expect(r.address.province?.pcode).toBe('KHM.023');
  });

  it('province filter and bbox', async () => {
    const inPP = cand({ osmId: 1, lat: 11.55, lon: 104.92 });
    const elsewhere = cand({ osmId: 2, lat: 13.7, lon: 107 });
    const indexOutside = cand({ osmId: 3, lat: 13.7, lon: 107, source: 'name-index' });
    const { svc, engine } = geocoder([inPP, elsewhere], [indexOutside], c => (c.lat > 13 ? [RATANAKIRI] : [PHNOM_PENH]));
    const byProvince = await svc.search({ q: 'x', lang: 'en', limit: 5, province: 'Phnom Penh' } as any);
    expect(byProvince.data.map(d => d.id)).toEqual(['N1']);
    // the engine search is limited to the province's extent
    expect((engine.search as jest.Mock).mock.calls[0][1]).toMatchObject({ viewbox: [104.7, 11.4, 105.1, 11.8], bounded: true });
    await expect(svc.search({ q: 'x', lang: 'en', limit: 5, province: 'Atlantis' } as any)).rejects.toMatchObject({ status: 422 });
    const byBbox = await svc.search({ q: 'x', lang: 'en', limit: 5, bbox: '104.8,11.5,105,11.6' } as any);
    expect(byBbox.data.map(d => d.id)).not.toContain('N3'); // index results are filtered locally
    expect((engine.search as jest.Mock).mock.calls[1][1]).toMatchObject({ viewbox: [104.8, 11.5, 105, 11.6], bounded: true });
  });

  it('rejects an inverted bbox with 422', async () => {
    const { svc } = geocoder([], [], () => []);
    await expect(svc.search({ q: 'x', lang: 'en', limit: 5, bbox: '105,11.6,104.8,11.5' } as any)).rejects.toMatchObject({ status: 422 });
  });

  it.each([
    ['12', true],
    ['KHM.012', true],
    ['phnom penh', true],
    ['ភ្នំពេញ', true],
    ['  Phnom-Penh ', true],
    ['PhnomPenh capital', true],
    ['Kandal', false]
  ])('matchesProvince(%s) = %s', (wanted, ok) => expect(matchesProvince([PHNOM_PENH], wanted)).toBe(ok));

  it.each([
    ['Siem Reap', 'Siemreap'],
    ['Ratanakiri', 'Ratanak Kiri'],
    ['Sihanoukville', 'Preah Sihanouk']
  ])('matchesProvince: %s matches COD-AB %s', (wanted, codab) =>
    expect(matchesProvince([{ ...PHNOM_PENH, name_en: codab, code: 99, pcode: 'KHM.099' }], wanted)).toBe(true)
  );
});

describe('RoutingService', () => {
  const engineRoute: EngineRoute = {
    distanceM: 3000,
    durationS: 600,
    legs: [
      { distanceM: 1000, durationS: 200, shape: [[104.9, 11.5], [104.91, 11.51]], steps: [{ instruction: 'Go', maneuver: 1, distanceM: 1000, durationS: 200, streetNames: [], location: [104.9, 11.5] }] },
      { distanceM: 2000, durationS: 400, shape: [[104.91, 11.51], [104.92, 11.52]], steps: [] }
    ]
  };
  const make = (over: Partial<RoutingProvider> = {}, opt?: OptimizationProvider, env: any = {}) => {
    const router: RoutingProvider = { route: jest.fn(async () => engineRoute), matrix: jest.fn(), status: jest.fn(), ...over };
    const optimizer = opt ?? ({ solve: jest.fn(), status: jest.fn() } as any);
    return { svc: new RoutingService(router, optimizer, fakeDataset(), noCache, env), router, optimizer };
  };

  it('driver → pickup → stops; eta factor on durations only; geometry joined without repeating leg ends', async () => {
    const { svc, router } = make();
    const r = await svc.route({
      profile: 'motorcycle', driverLocation: { lat: 11.5, lon: 104.9 }, pickup: { lat: 11.51, lon: 104.91 },
      stops: [{ lat: 11.52, lon: 104.92, id: 'P1' }], instructions: true, geometryFormat: 'geojson', language: 'km'
    } as any);
    expect((router.route as jest.Mock).mock.calls[0][1]).toMatchObject({ costing: 'motorcycle', costingOptions: { exclude_tolls: true }, etaFactor: 1.2 });
    expect(r.data.waypoints.map(w => w.role)).toEqual(['driver', 'pickup', 'stop']);
    expect(r.data.distanceM).toBe(3000);
    expect(r.data.durationS).toBe(720);
    expect(r.data.legs[0].durationS).toBe(240);
    expect(r.data.geometry).toEqual({ format: 'geojson', value: { type: 'LineString', coordinates: [[104.9, 11.5], [104.91, 11.51], [104.92, 11.52]] } });
    expect(r.meta.warnings?.[0]).toMatch(/English only/);
  });

  it('ETA_FACTOR_* overrides the dataset value', async () => {
    const { svc } = make({}, undefined, { ETA_FACTOR_CAR: 1.5 });
    const r = await svc.route({ profile: 'car', stops: [{ lat: 11.5, lon: 104.9 }, { lat: 11.52, lon: 104.92 }], instructions: false, geometryFormat: 'polyline6' } as any);
    expect(r.data.etaFactor).toBe(1.5);
    expect(r.data.durationS).toBe(900);
    expect(r.data.legs[0].steps).toBeUndefined();
  });

  it('needs two points; refuses points outside the map', async () => {
    const { svc } = make();
    await expect(svc.route({ profile: 'car', stops: [{ lat: 11.5, lon: 104.9 }] } as any)).rejects.toMatchObject({ status: 422, errorCode: 'VALIDATION_FAILED' });
    await expect(svc.route({ profile: 'car', stops: [{ lat: 11.5, lon: 104.9 }, { lat: 13.75, lon: 100.5 }] } as any)).rejects.toMatchObject({
      errorCode: 'OUT_OF_COVERAGE',
      details: [{ field: 'stops.1', errors: ['outside the map coverage'] }]
    });
  });

  it('a dataset without the profile → 503 DATASET_UNAVAILABLE', async () => {
    const router = { route: jest.fn(), matrix: jest.fn(), status: jest.fn() };
    const svc = new RoutingService(router, {} as any, fakeDataset({ ...MANIFEST, routing: null }), noCache, {} as any);
    await expect(svc.route({ profile: 'car', stops: [{ lat: 11.5, lon: 104.9 }, { lat: 11.6, lon: 104.9 }] } as any)).rejects.toMatchObject({ status: 503 });
  });

  it('matrix: cell limit and eta factor', async () => {
    const { svc } = make({ matrix: jest.fn(async () => ({ distancesM: [[0, 1000]], durationsS: [[0, 100]] })) });
    const r = await svc.matrix({ profile: 'motorcycle', sources: [{ lat: 11.5, lon: 104.9 }], destinations: [{ lat: 11.5, lon: 104.9 }, { lat: 11.6, lon: 104.9 }] });
    expect(r.data.durationsS).toEqual([[0, 120]]);
    const many = Array.from({ length: 51 }, () => ({ lat: 11.5, lon: 104.9 }));
    await expect(svc.matrix({ profile: 'car', sources: many, destinations: many })).rejects.toMatchObject({ errorCode: 'TOO_MANY_LOCATIONS' });
  });

  describe('optimize', () => {
    const shipments = [
      { id: 'A', pickup: { location: { lat: 11.56, lon: 104.92 }, serviceS: 60 }, delivery: { location: { lat: 11.55, lon: 104.93 }, serviceS: 120 } },
      { id: 'B', pickup: { location: { lat: 11.56, lon: 104.92 }, serviceS: 60 }, delivery: { location: { lat: 11.54, lon: 104.89 }, serviceS: 120 } }
    ];
    const square = (n: number, v: number | null = 100) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : v)));

    it('dedupes locations, maps ids back, routes the chosen order, scales driving time only', async () => {
      const solve = jest.fn(async (input: any) => {
        expect(input.durations).toHaveLength(4); // start + shared pickup + 2 drops
        expect(input.shipments.map((s: any) => s.pickup.index)).toEqual([1, 1]);
        return {
          steps: [
            { type: 'start', index: 0, arrivalS: 0, travelS: 0, distanceM: 0, serviceS: 0 },
            { type: 'pickup', id: 1, index: 1, arrivalS: 100, travelS: 100, distanceM: 500, serviceS: 60 },
            { type: 'pickup', id: 2, index: 1, arrivalS: 160, travelS: 100, distanceM: 500, serviceS: 60 },
            { type: 'delivery', id: 2, index: 3, arrivalS: 320, travelS: 200, distanceM: 1500, serviceS: 120 },
            { type: 'delivery', id: 1, index: 2, arrivalS: 540, travelS: 300, distanceM: 2500, serviceS: 120 }
          ],
          unassigned: []
        } as any;
      });
      const { svc, router } = make({ matrix: jest.fn(async () => ({ distancesM: square(4, 1000), durationsS: square(4) })) }, { solve, status: jest.fn() });
      const r = await svc.optimize({ profile: 'motorcycle', vehicle: { start: { lat: 11.57, lon: 104.91 } }, jobs: [], shipments, instructions: false, geometryFormat: 'polyline6' } as any);
      expect(r.data.stops.map(s => `${s.type}:${s.id}`)).toEqual(['start:null', 'pickup:A', 'pickup:B', 'delivery:B', 'delivery:A']);
      expect(r.data.stops[3].arrivalS).toBe(Math.round(200 * 1.2 + (320 - 200)));
      // The two pickups at one place become one waypoint of the road route.
      expect((router.route as jest.Mock).mock.calls[0][0]).toHaveLength(4);
      expect(r.data.summary.serviceS).toBe(360);
    });

    it('a location cut off by road → 422 UNREACHABLE_LOCATION naming it', async () => {
      const d = square(4);
      d[0][3] = d[1][3] = d[2][3] = d[3][0] = d[3][1] = d[3][2] = null;
      const { svc } = make({ matrix: jest.fn(async () => ({ distancesM: d, durationsS: d })) });
      await expect(
        svc.optimize({ profile: 'car', vehicle: { start: { lat: 11.57, lon: 104.91 } }, jobs: [], shipments, instructions: false } as any)
      ).rejects.toMatchObject({ errorCode: 'UNREACHABLE_LOCATION', details: [{ field: 'shipments.1.delivery.location' }] });
    });

    it('rejects duplicate ids and empty problems', async () => {
      const { svc } = make();
      await expect(svc.optimize({ profile: 'car', vehicle: { start: { lat: 11.5, lon: 104.9 } }, jobs: [], shipments: [] } as any)).rejects.toMatchObject({ status: 422 });
      await expect(
        svc.optimize({ profile: 'car', vehicle: { start: { lat: 11.5, lon: 104.9 } }, jobs: [{ id: 'A', location: { lat: 11.5, lon: 104.9 }, serviceS: 0 }], shipments } as any)
      ).rejects.toMatchObject({ message: "Duplicate id 'A' in jobs/shipments" });
    });
  });
});
