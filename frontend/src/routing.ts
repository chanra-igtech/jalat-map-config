import { haversineMeters, type LngLat } from "./geo";

export type VehicleProfile = "motorcycle" | "car";

export interface RouteRequest {
  profile: VehicleProfile;
  /** Visiting order: driver → pickup → deliveries. At least two points. */
  waypoints: LngLat[];
}

export interface RouteLeg {
  distanceMeters: number;
  durationSeconds: number;
}

export interface RouteResult {
  geometry: GeoJSON.LineString;
  distanceMeters: number;
  durationSeconds: number;
  legs: RouteLeg[];
  /** True if this isn't a road route (the UI shows a warning). */
  approximate: boolean;
  /** Human-readable name of the engine that produced it. */
  source: string;
}

export interface RoutingProvider {
  route(request: RouteRequest, signal?: AbortSignal): Promise<RouteResult>;
}

/**
 * Placeholder until the routing engine exists (Phase 4). It joins waypoints with straight
 * lines and estimates time at an assumed average urban speed. It ignores the road
 * network, so real distances are longer, often by 30–40% in Phnom Penh.
 */
export class StraightLineRouter implements RoutingProvider {
  static readonly AVERAGE_SPEED_KMH: Record<VehicleProfile, number> = { motorcycle: 25, car: 20 };

  async route({ profile, waypoints }: RouteRequest): Promise<RouteResult> {
    if (waypoints.length < 2) throw new Error("a route needs at least two points");
    const metersPerSecond = (StraightLineRouter.AVERAGE_SPEED_KMH[profile] * 1000) / 3600;
    const legs: RouteLeg[] = [];
    for (let i = 1; i < waypoints.length; i++) {
      const distanceMeters = haversineMeters(waypoints[i - 1], waypoints[i]);
      legs.push({ distanceMeters, durationSeconds: distanceMeters / metersPerSecond });
    }
    return {
      geometry: { type: "LineString", coordinates: waypoints },
      distanceMeters: legs.reduce((sum, l) => sum + l.distanceMeters, 0),
      durationSeconds: legs.reduce((sum, l) => sum + l.durationSeconds, 0),
      legs,
      approximate: true,
      source: "straight-line estimate",
    };
  }
}
