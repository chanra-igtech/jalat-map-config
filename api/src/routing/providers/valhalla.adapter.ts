import { HttpStatus } from '@nestjs/common';

import { AppError, ErrorCode } from '../../common/errors';
import { LatLon, decodePolyline } from '../../common/geo';
import { Upstream, UpstreamHttpError } from '../../common/upstream';
import { CostingProfile, EngineMatrix, EngineRoute, RoutingProvider } from './routing.provider';

interface ValhallaManeuver {
  type: number;
  instruction: string;
  length: number;
  time: number;
  street_names?: string[];
  begin_shape_index: number;
}
export interface ValhallaRouteResponse {
  trip: {
    summary: { length: number; time: number };
    legs: { summary: { length: number; time: number }; shape: string; maneuvers?: ValhallaManeuver[] }[];
  };
}
export interface ValhallaMatrixResponse {
  sources_to_targets: { distance: number | null; time: number | null }[][];
}

/** Valhalla error codes (https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/#http-status-codes-and-conditions). */
export function mapValhallaError(e: unknown): unknown {
  if (!(e instanceof UpstreamHttpError)) return e;
  const body = (e.body ?? {}) as { error_code?: number; error?: string };
  const code = body.error_code ?? 0;
  const msg = body.error ?? 'request rejected by the routing engine';
  if (code === 442 || code === 443) return new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.NO_ROUTE, 'No route found between these locations');
  if (code === 170 || code === 171) {
    return new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.LOCATION_NOT_ROUTABLE, 'A location is too far from any road this vehicle may use');
  }
  if (code >= 150 && code <= 158) return new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.TOO_MANY_LOCATIONS, msg);
  return new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.VALIDATION_FAILED, `Routing request rejected: ${msg}`);
}

const costing = (p: CostingProfile) => ({ costing: p.costing, costing_options: { [p.costing]: p.costingOptions } });

export class ValhallaAdapter implements RoutingProvider {
  constructor(private readonly http: Upstream) {}

  async route(locations: LatLon[], profile: CostingProfile, opts: { instructions: boolean }): Promise<EngineRoute> {
    let r: ValhallaRouteResponse;
    try {
      r = await this.http.post<ValhallaRouteResponse>('/route', {
        locations: locations.map(l => ({ lat: l.lat, lon: l.lon, type: 'break' })),
        ...costing(profile),
        directions_type: opts.instructions ? 'instructions' : 'none',
        directions_options: { units: 'kilometers', language: 'en-US' }
      });
    } catch (e) {
      throw mapValhallaError(e);
    }
    return toEngineRoute(r);
  }

  async matrix(sources: LatLon[], targets: LatLon[], profile: CostingProfile): Promise<EngineMatrix> {
    let r: ValhallaMatrixResponse;
    try {
      r = await this.http.post<ValhallaMatrixResponse>('/sources_to_targets', {
        sources: sources.map(l => ({ lat: l.lat, lon: l.lon })),
        targets: targets.map(l => ({ lat: l.lat, lon: l.lon })),
        ...costing(profile),
        units: 'kilometers'
      });
    } catch (e) {
      throw mapValhallaError(e);
    }
    return {
      distancesM: r.sources_to_targets.map(row => row.map(c => (c.distance == null ? null : Math.round(c.distance * 1000)))),
      durationsS: r.sources_to_targets.map(row => row.map(c => (c.time == null ? null : c.time)))
    };
  }

  async status(): Promise<{ ok: boolean; version?: string }> {
    const s = await this.http.get<{ version?: string }>('/status', {}, 3000);
    return { ok: true, version: s.version };
  }
}

export function toEngineRoute(r: ValhallaRouteResponse): EngineRoute {
  return {
    distanceM: Math.round(r.trip.summary.length * 1000),
    durationS: r.trip.summary.time,
    legs: r.trip.legs.map(leg => {
      const shape = decodePolyline(leg.shape, 6);
      return {
        distanceM: Math.round(leg.summary.length * 1000),
        durationS: leg.summary.time,
        shape,
        steps: (leg.maneuvers ?? []).map(m => ({
          instruction: m.instruction,
          maneuver: m.type,
          distanceM: Math.round(m.length * 1000),
          durationS: m.time,
          streetNames: m.street_names ?? [],
          location: shape[Math.min(m.begin_shape_index, shape.length - 1)]
        }))
      };
    })
  };
}
