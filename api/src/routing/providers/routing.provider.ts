import { LatLon } from '../../common/geo';

/** A routing profile as validated with the dataset's graph (manifest.routing.profiles). */
export interface CostingProfile {
  name: string;
  costing: string;
  costingOptions: Record<string, unknown>;
  /** Duration multiplier for traffic; distances are never scaled. */
  etaFactor: number;
}

export interface RouteStep {
  instruction: string;
  /** Valhalla maneuver type (https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/#trip-legs-and-maneuvers). */
  maneuver: number;
  distanceM: number;
  durationS: number;
  streetNames: string[];
  /** [lon, lat] where the step begins. */
  location: [number, number];
}

export interface EngineLeg {
  distanceM: number;
  /** Free-flow duration, before the eta factor. */
  durationS: number;
  /** [lon, lat] */
  shape: [number, number][];
  steps: RouteStep[];
}

export interface EngineRoute {
  distanceM: number;
  durationS: number;
  legs: EngineLeg[];
}

export interface EngineMatrix {
  /** [source][target], null where no route exists. */
  distancesM: (number | null)[][];
  /** Free-flow seconds, before the eta factor. */
  durationsS: (number | null)[][];
}

/** Engine-independent routing interface (implemented by ValhallaAdapter). */
export interface RoutingProvider {
  route(locations: LatLon[], profile: CostingProfile, opts: { instructions: boolean }): Promise<EngineRoute>;
  matrix(sources: LatLon[], targets: LatLon[], profile: CostingProfile): Promise<EngineMatrix>;
  status(): Promise<{ ok: boolean; version?: string }>;
}

export interface OptimizationInput {
  profile: string;
  /** Square cost matrices over all locations, from the routing engine. */
  durations: number[][];
  distances: number[][];
  vehicle: { startIndex: number; endIndex?: number; capacity?: number };
  jobs: { id: number; index: number; serviceS: number }[];
  shipments: { id: number; pickup: { index: number; serviceS: number }; delivery: { index: number; serviceS: number } }[];
}

export interface OptimizationStep {
  type: 'start' | 'job' | 'pickup' | 'delivery' | 'end';
  id?: number;
  index: number;
  /** Seconds from the start: driving (travelS) + service + waiting. */
  arrivalS: number;
  travelS: number;
  distanceM: number;
  serviceS: number;
}

export interface OptimizationOutput {
  steps: OptimizationStep[];
  unassigned: { id: number; type: 'job' | 'pickup' | 'delivery' }[];
}

/** Engine-independent optimisation interface (implemented by VroomAdapter). */
export interface OptimizationProvider {
  solve(input: OptimizationInput): Promise<OptimizationOutput>;
  status(): Promise<{ ok: boolean; version?: string }>;
}

export const ROUTING_PROVIDER = Symbol('ROUTING_PROVIDER');
export const OPTIMIZATION_PROVIDER = Symbol('OPTIMIZATION_PROVIDER');
