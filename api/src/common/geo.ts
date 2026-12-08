import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsLatitude, IsLongitude, IsNumber } from 'class-validator';

export class LatLonDto {
  @ApiProperty({ example: 11.5564, description: 'Latitude, WGS84' })
  @Type(() => Number)
  @IsNumber()
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 104.916, description: 'Longitude, WGS84' })
  @Type(() => Number)
  @IsNumber()
  @IsLongitude()
  lon: number;
}

export interface LatLon {
  lat: number;
  lon: number;
}

/** Great-circle distance in metres. */
export function haversineM(a: LatLon, b: LatLon): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

/** Rounds to `dp` decimal places (5 dp ≈ 1.1 m): used for cache keys. */
export const round = (n: number, dp = 5) => Math.round(n * 10 ** dp) / 10 ** dp;

/** true if the point lies in [minLon, minLat, maxLon, maxLat] grown by `marginDeg`. */
export function inBounds(p: LatLon, b: [number, number, number, number], marginDeg = 0): boolean {
  return p.lon >= b[0] - marginDeg && p.lat >= b[1] - marginDeg && p.lon <= b[2] + marginDeg && p.lat <= b[3] + marginDeg;
}

/** Decodes an encoded polyline (Valhalla uses precision 6) to [lon, lat] pairs. */
export function decodePolyline(encoded: string, precision = 6): [number, number][] {
  const factor = 10 ** precision;
  const out: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < encoded.length) {
    for (const which of [0, 1]) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        byte = encoded.charCodeAt(index++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lon += delta;
    }
    out.push([lon / factor, lat / factor]);
  }
  return out;
}

/** Encodes [lon, lat] pairs as an encoded polyline. */
export function encodePolyline(coords: [number, number][], precision = 6): string {
  const factor = 10 ** precision;
  let out = '';
  let prevLat = 0;
  let prevLon = 0;
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const [lon, lat] of coords) {
    const la = Math.round(lat * factor);
    const lo = Math.round(lon * factor);
    out += enc(la - prevLat) + enc(lo - prevLon);
    prevLat = la;
    prevLon = lo;
  }
  return out;
}
