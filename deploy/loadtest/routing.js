// Routing at 20 requests/s: 70% routes (driver → pickup → 1–5 drops in one city), 20% 5×5
// matrices, 10% optimisations (1 pickup + 6 drops). Random points, so the route cache rarely helps.
// Target: route and matrix p95 < 1 s, optimize p95 < 3 s, errors < 1%.
import http from 'k6/http';
import { check } from 'k6';
import { API_KEY, BASE, pickCity, pointIn } from './common.js';

const RATE = Number(__ENV.RATE || 20);
http.setResponseCallback(http.expectedStatuses(200, 422)); // 422: not a failure of the service

export const options = {
  insecureSkipTLSVerify: true,
  scenarios: {
    routing: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '3m', preAllocatedVUs: 40, maxVUs: 200 },
  },
  thresholds: {
    'http_req_duration{kind:route}': ['p(95)<1000'],
    'http_req_duration{kind:matrix}': ['p(95)<1000'],
    'http_req_duration{kind:optimize}': ['p(95)<3000'],
    http_req_failed: ['rate<0.01'],
  },
};

const post = (path, body, kind) =>
  http.post(`${BASE}/api/v1/routing/${path}`, JSON.stringify(body), { headers: { 'x-api-key': API_KEY, 'content-type': 'application/json' }, tags: { kind } });
const profile = () => (Math.random() < 0.8 ? 'motorcycle' : 'car');

export default function () {
  const city = pickCity();
  const pts = n => Array.from({ length: n }, () => pointIn(city));
  const r = Math.random();
  let res;
  if (r < 0.7) {
    res = post('route', { profile: profile(), driverLocation: pointIn(city), pickup: pointIn(city), stops: pts(1 + Math.floor(Math.random() * 5)), instructions: Math.random() < 0.5 }, 'route');
  } else if (r < 0.9) {
    const p = pts(5);
    res = post('matrix', { profile: profile(), sources: p, destinations: p }, 'matrix');
  } else {
    const pickup = pointIn(city);
    res = post('optimize', {
      profile: 'motorcycle',
      vehicle: { start: pointIn(city) },
      shipments: pts(6).map((d, i) => ({ id: `LT-${i}`, pickup: { location: pickup, serviceS: 30 }, delivery: { location: d, serviceS: 120 } })),
    }, 'optimize');
  }
  // 422 = a random point the map can't route to (sea, no road): valid input, expected sometimes.
  check(res, { 'status 200 or 422': x => x.status === 200 || x.status === 422 });
}
