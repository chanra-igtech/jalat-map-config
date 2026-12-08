import { AppError } from '../src/common/errors';
import { decodePolyline, encodePolyline } from '../src/common/geo';
import { NominatimAdapter } from '../src/geocoding/providers/nominatim.adapter';
import { ValhallaAdapter } from '../src/routing/providers/valhalla.adapter';
import { VroomAdapter } from '../src/routing/providers/vroom.adapter';
import { fixture, upstream } from './helpers';

const MOTO = { name: 'motorcycle', costing: 'motorcycle', costingOptions: { exclude_tolls: true }, etaFactor: 1 };

describe('NominatimAdapter (recorded responses)', () => {
  it('maps search results to candidates with names and the engine address', async () => {
    const { http, calls } = upstream('nominatim', [[/\/search\?/, 200, fixture('nominatim-search-central-market.json')]]);
    const [first] = await new NominatimAdapter(http).search('Central Market', { lang: 'en', limit: 5, countryCodes: 'kh', viewbox: [104.8, 11.5, 105, 11.6], bounded: true });
    expect(first).toMatchObject({ osmType: 'W', osmId: 377373297, category: 'amenity', type: 'marketplace', source: 'nominatim' });
    expect(first.names['name:km']).toBe('ផ្សារធំថ្មី');
    expect(first.engineAddress?.road).toBe('Calmette (Street 53)');
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('viewbox')).toBe('104.8,11.6,105,11.5'); // Nominatim order: left,top,right,bottom
    expect(url.searchParams.get('bounded')).toBe('1');
    expect(url.searchParams.get('countrycodes')).toBe('kh');
  });

  it("reads the object's own addr:* tags from /details", async () => {
    const { http } = upstream('nominatim', [[/\/details\?/, 200, fixture('nominatim-details-own-postcode.json')]]);
    expect(await new NominatimAdapter(http).ownAddressTags('N', 9900150719)).toEqual({ housenumber: null, street: null, postcode: '12000' });
  });

  it('unknown object on /details → null, not an error', async () => {
    const { http } = upstream('nominatim', [[/\/details\?/, 404, { error: { code: 404, message: 'No place with that OSM ID found.' } }]]);
    expect(await new NominatimAdapter(http).ownAddressTags('N', 1)).toBeNull();
  });

  it('reverse with nothing nearby → null', async () => {
    const { http } = upstream('nominatim', [[/\/reverse\?/, 200, { error: 'Unable to geocode' }]]);
    expect(await new NominatimAdapter(http).reverse(9, 102, 'en')).toBeNull();
  });

  it('reverse maps the nearest object', async () => {
    const { http } = upstream('nominatim', [[/\/reverse\?/, 200, fixture('nominatim-reverse-central-market.json')]]);
    const r = await new NominatimAdapter(http).reverse(11.5696, 104.9211, 'en');
    expect(r?.osmType).toMatch(/^[NWR]$/);
    expect(r?.engineAddress).toBeTruthy();
  });
});

describe('ValhallaAdapter (recorded responses)', () => {
  it('converts a 3-stop route: metres, legs, decoded shape, steps', async () => {
    const raw = fixture('valhalla-route-3-stops.json');
    const { http, calls } = upstream('valhalla', [[/\/route$/, 200, raw]]);
    const r = await new ValhallaAdapter(http).route(
      [{ lat: 11.5564, lon: 104.916 }, { lat: 11.5696, lon: 104.9211 }, { lat: 11.55, lon: 104.9282 }],
      MOTO,
      { instructions: true }
    );
    expect(calls[0].body).toMatchObject({ costing: 'motorcycle', costing_options: { motorcycle: { exclude_tolls: true } }, directions_type: 'instructions' });
    expect(r.legs).toHaveLength(2);
    expect(r.distanceM).toBe(Math.round(raw.trip.summary.length * 1000));
    expect(r.legs[0].shape[0][0]).toBeCloseTo(104.916, 2); // [lon, lat]
    expect(r.legs[0].shape[0][1]).toBeCloseTo(11.5564, 2);
    expect(r.legs[0].steps[0].instruction).toMatch(/\w/);
    expect(r.legs.reduce((a, l) => a + l.distanceM, 0)).toBeCloseTo(r.distanceM, -1);
  });

  it('maps "no path" (442) to NO_ROUTE', async () => {
    const { http } = upstream('valhalla', [[/\/route$/, 400, fixture('valhalla-route-error.json')]]);
    await expect(new ValhallaAdapter(http).route([{ lat: 11.5, lon: 104.9 }, { lat: 10.4, lon: 103.3 }], MOTO, { instructions: false })).rejects.toMatchObject({
      errorCode: 'NO_ROUTE',
      status: 422
    });
  });

  it('maps "no suitable edges" (171) to LOCATION_NOT_ROUTABLE', async () => {
    const { http } = upstream('valhalla', [[/\/route$/, 400, { error_code: 171, error: 'No suitable edges near location' }]]);
    await expect(new ValhallaAdapter(http).route([{ lat: 11.5, lon: 104.9 }, { lat: 11.6, lon: 104.9 }], MOTO, { instructions: false })).rejects.toMatchObject({
      errorCode: 'LOCATION_NOT_ROUTABLE'
    });
  });

  it('converts a matrix to metres and keeps null for no route', async () => {
    const raw = fixture('valhalla-matrix-2x3.json');
    raw.sources_to_targets[1][2] = { ...raw.sources_to_targets[1][2], distance: null, time: null };
    const { http } = upstream('valhalla', [[/\/sources_to_targets$/, 200, raw]]);
    const m = await new ValhallaAdapter(http).matrix([{ lat: 0, lon: 0 }, { lat: 0, lon: 0 }], [{ lat: 0, lon: 0 }, { lat: 0, lon: 0 }, { lat: 0, lon: 0 }], MOTO);
    expect(m.distancesM[0][0]).toBe(Math.round(raw.sources_to_targets[0][0].distance * 1000));
    expect(m.distancesM[1][2]).toBeNull();
    expect(m.durationsS[1][2]).toBeNull();
  });
});

describe('VroomAdapter (recorded solution)', () => {
  const { problem, solution } = fixture('vroom-1-pickup-3-drops.json');
  const input = {
    profile: 'motorcycle',
    durations: problem.matrices.motorcycle.durations,
    distances: problem.matrices.motorcycle.distances,
    vehicle: { startIndex: 0 },
    jobs: [],
    shipments: [1, 2, 3].map(i => ({ id: i, pickup: { index: 1, serviceS: 60 }, delivery: { index: i + 1, serviceS: 120 } }))
  };

  it('builds the problem VROOM solved', () => {
    expect(VroomAdapter.problem(input)).toEqual(problem);
  });

  it('maps steps and keeps every pickup before its delivery', async () => {
    const { http } = upstream('vroom', [[/\/solve$/, 200, solution]]);
    const out = await new VroomAdapter(http, 5000).solve(input);
    expect(out.unassigned).toEqual([]);
    const seen = new Set<number>();
    for (const s of out.steps) {
      if (s.type === 'pickup') seen.add(s.id!);
      if (s.type === 'delivery') expect(seen.has(s.id!)).toBe(true);
    }
    expect(out.steps[0].type).toBe('start');
  });

  it('solver busy (429) → 503 with Retry-After', async () => {
    const { http } = upstream('vroom', [[/\/solve$/, 429, { code: 429, error: 'solver busy' }]]);
    const err = await new VroomAdapter(http, 5000).solve(input).catch(e => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.status).toBe(503);
    expect(err.headers['Retry-After']).toBe('2');
  });
});

describe('polyline6', () => {
  it('round-trips the recorded Valhalla shape', () => {
    const shape = fixture('valhalla-route-3-stops.json').trip.legs[0].shape;
    expect(encodePolyline(decodePolyline(shape))).toBe(shape);
  });
});
