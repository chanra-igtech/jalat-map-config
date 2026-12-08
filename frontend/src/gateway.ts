import type { LngLat } from "./geo";
import type { RouteLeg, RouteRequest, RouteResult, RoutingProvider, VehicleProfile } from "./routing";
import type { GeocodingProvider, SearchResult } from "./search";

/** Settings served by the edge at /config.json (see services/nginx). */
export interface RuntimeConfig {
  apiBaseUrl: string;
  apiKey: string;
}

/** The gateway settings, or null when no API key is configured (the app then works offline). */
export async function loadRuntimeConfig(fetchImpl: typeof fetch = fetch): Promise<RuntimeConfig | null> {
  const env = import.meta.env;
  if (env.VITE_API_KEY) return { apiBaseUrl: env.VITE_API_URL ?? "/api/v1", apiKey: env.VITE_API_KEY };
  try {
    const res = await fetchImpl("/config.json", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<RuntimeConfig>;
    return body.apiKey ? { apiBaseUrl: body.apiBaseUrl ?? "/api/v1", apiKey: body.apiKey } : null;
  } catch {
    return null;
  }
}

/** The gateway's error envelope. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
    message: string,
  ) {
    super(message);
  }
}

export class ApiClient {
  constructor(
    private readonly config: RuntimeConfig,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  async request<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.fetchImpl(this.config.apiBaseUrl.replace(/\/$/, "") + path, {
      method,
      signal,
      headers: { "x-api-key": this.config.apiKey, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { data?: T; message?: string; errorCode?: string };
    if (!res.ok) throw new ApiError(res.status, json.errorCode ?? `HTTP_${res.status}`, json.message ?? `HTTP ${res.status}`);
    return json.data as T;
  }
}

interface ApiAdminUnit {
  name: string;
  typeLabel: string | null;
}
interface ApiPlace {
  id: string;
  name: string | null;
  names: { km: string | null; en: string | null };
  matchedName?: string;
  type: string;
  lat: number;
  lon: number;
  address: { district: ApiAdminUnit | null; province: ApiAdminUnit | null };
}

const unitText = (u: ApiAdminUnit | null) => (u ? (u.typeLabel && u.typeLabel !== "Capital" && u.typeLabel !== "Province" ? `${u.typeLabel} ${u.name}` : u.name) : null);

/** Gateway autocomplete: partial words and parts of Khmer names, biased to the map centre. */
export class GatewayGeocoder implements GeocodingProvider {
  readonly description = "Search all of Cambodia, in Khmer or English (OpenStreetMap + official boundaries)";

  constructor(
    private readonly api: ApiClient,
    private readonly center: () => LngLat,
  ) {}

  async search(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
    const q = query.trim();
    if (q.length < 2) return [];
    const [lon, lat] = this.center();
    const params = new URLSearchParams({ q, limit: "8", lang: "en", lat: lat.toFixed(4), lon: lon.toFixed(4) });
    const places = await this.api.request<ApiPlace[]>("GET", `/geocoding/autocomplete?${params}`, undefined, signal);
    return places.map((p) => ({
      id: p.id,
      name: p.name ?? p.matchedName ?? p.id,
      nameKm: p.names.km ?? undefined,
      nameEn: p.names.en ?? undefined,
      kind: [p.type.replace(/_/g, " "), unitText(p.address.district), unitText(p.address.province)].filter(Boolean).join(" · "),
      position: [p.lon, p.lat],
    }));
  }
}

interface ApiRoute {
  distanceM: number;
  durationS: number;
  geometry: { format: "geojson"; value: GeoJSON.LineString };
  legs: { distanceM: number; durationS: number }[];
}

/** Road routes from the gateway (Valhalla), in the order given. */
export class GatewayRouter implements RoutingProvider {
  constructor(private readonly api: ApiClient) {}

  async route({ profile, waypoints }: RouteRequest, signal?: AbortSignal): Promise<RouteResult> {
    const r = await this.api.request<ApiRoute>(
      "POST",
      "/routing/route",
      { profile, stops: waypoints.map(([lon, lat]) => ({ lat, lon })), instructions: false, geometryFormat: "geojson" },
      signal,
    );
    const legs: RouteLeg[] = r.legs.map((l) => ({ distanceMeters: l.distanceM, durationSeconds: l.durationS }));
    return {
      geometry: r.geometry.value,
      distanceMeters: r.distanceM,
      durationSeconds: r.durationS,
      legs,
      approximate: false,
      source: "road route",
    };
  }
}

export interface OptimizeInput {
  profile: VehicleProfile;
  driver?: LngLat;
  pickup?: LngLat;
  /** Deliveries with the caller's ids. */
  deliveries: { id: string; position: LngLat }[];
}

/**
 * The best delivery order. With a pickup, each delivery is a shipment (collected at the pickup
 * first); without one, deliveries are plain jobs. The route starts at the driver, else the pickup.
 */
export async function optimizeDeliveries(api: ApiClient, input: OptimizeInput): Promise<string[]> {
  const start = input.driver ?? input.pickup ?? input.deliveries[0]?.position;
  if (!start) return [];
  const at = ([lon, lat]: LngLat) => ({ lat, lon });
  const body = {
    profile: input.profile,
    vehicle: { start: at(start) },
    ...(input.pickup
      ? { shipments: input.deliveries.map((d) => ({ id: d.id, pickup: { location: at(input.pickup!) }, delivery: { location: at(d.position) } })) }
      : { jobs: input.deliveries.map((d) => ({ id: d.id, location: at(d.position) })) }),
  };
  const r = await api.request<{ stops: { type: string; id: string | null }[] }>("POST", "/routing/optimize", body);
  return r.stops.filter((s) => (s.type === "delivery" || s.type === "job") && s.id).map((s) => s.id!);
}
