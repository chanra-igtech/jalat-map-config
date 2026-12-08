// 500 drivers panning the map. Each one opens the map around a delivery area at z13–14 (the data
// ends at z14; phones zoomed further in overzoom z14 tiles), loads the visible 3×3 tiles, then
// pans one tile in a random direction every few seconds, sometimes changing zoom.
// Target: tile cache hit ratio > 90%, p95 < 200 ms, errors < 1%.
import http from 'k6/http';
import { sleep } from 'k6';
import { Rate } from 'k6/metrics';
import { BASE, pickCity, pointIn } from './common.js';

const cacheHit = new Rate('tile_cache_hit');
const DRIVERS = Number(__ENV.DRIVERS || 500);

export const options = {
  insecureSkipTLSVerify: true,
  scenarios: {
    drivers: {
      executor: 'ramping-vus',
      stages: [
        { duration: '1m', target: DRIVERS },
        { duration: __ENV.HOLD || '4m', target: DRIVERS },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    tile_cache_hit: ['rate>0.9'],
    'http_req_duration{kind:tile}': ['p(95)<200'],
    http_req_failed: ['rate<0.01'],
  },
};

const tileOf = (lon, lat, z) => {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return [x, y];
};

export default function () {
  const p = pointIn(pickCity());
  let z = Math.random() < 0.7 ? 14 : 13;
  let [x, y] = tileOf(p.lon, p.lat, z);
  for (let step = 0; step < 12; step++) {
    const reqs = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        reqs.push(['GET', `${BASE}/tiles/cambodia/${z}/${x + dx}/${y + dy}`, null, { tags: { kind: 'tile' }, headers: { 'Accept-Encoding': 'gzip' } }]);
    for (const r of http.batch(reqs)) {
      const status = r.headers['X-Cache-Status'];
      if (status) cacheHit.add(status === 'HIT');
    }
    sleep(3 + Math.random() * 5); // a driver looks at the map, then moves it
    const dir = Math.floor(Math.random() * 4);
    x += [1, -1, 0, 0][dir];
    y += [0, 0, 1, -1][dir];
    if (Math.random() < 0.1) { // zoom in or out around the same place
      if (z === 14) { z = 13; x = Math.floor(x / 2); y = Math.floor(y / 2); } else { z = 14; x = x * 2; y = y * 2; }
    }
  }
}
