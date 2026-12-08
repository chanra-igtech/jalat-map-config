// Shared settings for the k6 scripts (see run.sh).
export const BASE = __ENV.BASE_URL || 'https://nginx:8443';
export const API_KEY = __ENV.API_KEY || '';

// Where deliveries happen, weighted roughly by Jalat's order volume (Phnom Penh first).
// [name, lon, lat, weight, radius in degrees]
export const CITIES = [
  ['Phnom Penh', 104.916, 11.5564, 70, 0.06],
  ['Siem Reap', 103.8564, 13.3633, 10, 0.03],
  ['Battambang', 103.1982, 13.0957, 6, 0.025],
  ['Sihanoukville', 103.5221, 10.6276, 6, 0.03],
  ['Kampong Cham', 105.4635, 11.9934, 3, 0.02],
  ['Kampot', 104.1814, 10.6104, 3, 0.02],
  ['Takeo', 104.7983, 10.9908, 2, 0.02],
];
const TOTAL = CITIES.reduce((s, c) => s + c[3], 0);

export function pickCity() {
  let r = Math.random() * TOTAL;
  for (const c of CITIES) if ((r -= c[3]) < 0) return c;
  return CITIES[0];
}

export function pointIn(city) {
  const [, lon, lat, , radius] = city;
  return { lat: lat + (Math.random() * 2 - 1) * radius, lon: lon + (Math.random() * 2 - 1) * radius };
}
