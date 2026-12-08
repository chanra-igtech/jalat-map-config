#!/usr/bin/env node
/**
 * Capture real gateway responses into src/examples/*.json (the Swagger examples).
 *   GATEWAY_URL=http://localhost:8080/api/v1 API_KEY=jmk_... node scripts/capture-examples.mjs
 * Long arrays (results, steps, geometry) are trimmed so the docs stay readable.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.GATEWAY_URL ?? 'http://localhost:8080/api/v1';
const KEY = process.env.API_KEY;
if (!KEY) throw new Error('set API_KEY');
const OUT = join(import.meta.dirname, '..', 'src', 'examples');

async function call(path, body) {
  const r = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
    body: body && JSON.stringify(body)
  });
  const json = await r.json();
  if (r.status !== 200) throw new Error(`${path}: ${r.status} ${JSON.stringify(json)}`);
  return json.data;
}

const trimRoute = route => {
  if (route.geometry?.format === 'polyline6') route.geometry.value = route.geometry.value.slice(0, 120) + '…';
  for (const leg of route.legs ?? []) if (leg.steps) leg.steps = leg.steps.slice(0, 3);
  return route;
};

const PP = { lat: 11.5564, lon: 104.916 };
const MARKET = { lat: 11.5696, lon: 104.9211 };
const DROPS = [{ lat: 11.55, lon: 104.9282 }, { lat: 11.5449, lon: 104.8913 }, { lat: 11.5765, lon: 104.8997 }];

const examples = {
  styles: await call('/map/styles'),
  metadata: await call('/map/metadata'),
  search: (await call('/geocoding/search?q=Central%20Market&limit=2')).slice(0, 1),
  autocomplete: (await call('/geocoding/autocomplete?q=Battamb&limit=2')).slice(0, 2),
  reverse: await call('/geocoding/reverse?lat=11.5696&lon=104.9211'),
  route: trimRoute(await call('/routing/route', {
    profile: 'motorcycle', driverLocation: PP, pickup: MARKET, stops: [{ ...DROPS[0], id: 'JLT-1001' }]
  })),
  matrix: await call('/routing/matrix', { profile: 'motorcycle', sources: [PP], destinations: DROPS }),
  optimize: await call('/routing/optimize', {
    profile: 'motorcycle',
    vehicle: { start: PP },
    shipments: DROPS.map((d, i) => ({ id: `JLT-100${i + 1}`, pickup: { location: MARKET, serviceS: 60 }, delivery: { location: d, serviceS: 120 } }))
  }).then(o => ({ ...o, route: trimRoute(o.route) }))
};

for (const [name, data] of Object.entries(examples)) {
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(data, null, 2) + '\n');
  console.log(name, JSON.stringify(data).length, 'bytes');
}
