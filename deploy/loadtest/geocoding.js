// Geocoding at 50 requests/s: half searches (the golden query set: Khmer and English places,
// landmarks, streets), 30% autocomplete (prefixes of the same names), 20% reverse geocoding of
// random delivery points (never the same twice, so never cached).
// Target: p95 < 300 ms, errors < 1%.
import http from 'k6/http';
import { check } from 'k6';
import { API_KEY, BASE, pickCity, pointIn } from './common.js';

const golden = JSON.parse(open('/data/cambodia-geocoding.json')).cases;
const searches = golden.filter(c => c.kind === 'search');
const RATE = Number(__ENV.RATE || 50);

export const options = {
  insecureSkipTLSVerify: true,
  scenarios: {
    geocoding: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '3m', preAllocatedVUs: 40, maxVUs: 200 },
  },
  thresholds: {
    'http_req_duration{kind:search}': ['p(95)<300'],
    'http_req_duration{kind:autocomplete}': ['p(95)<300'],
    'http_req_duration{kind:reverse}': ['p(95)<300'],
    http_req_failed: ['rate<0.01'],
  },
};

const params = kind => ({ headers: { 'x-api-key': API_KEY }, tags: { kind } });
const any = list => list[Math.floor(Math.random() * list.length)];

export default function () {
  const r = Math.random();
  let res;
  if (r < 0.5) {
    const c = any(searches);
    res = http.get(`${BASE}/api/v1/geocoding/search?q=${encodeURIComponent(c.q)}&lang=${c.lang}&limit=5`, params('search'));
  } else if (r < 0.8) {
    const c = any(golden);
    const prefix = c.q.slice(0, Math.max(3, Math.floor(c.q.length * (0.4 + Math.random() * 0.6))));
    const p = pointIn(pickCity());
    res = http.get(`${BASE}/api/v1/geocoding/autocomplete?q=${encodeURIComponent(prefix)}&lang=${c.lang}&lat=${p.lat}&lon=${p.lon}`, params('autocomplete'));
  } else {
    const p = pointIn(pickCity());
    res = http.get(`${BASE}/api/v1/geocoding/reverse?lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}`, params('reverse'));
  }
  check(res, { 'status 200': x => x.status === 200 });
}
