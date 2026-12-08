import { HttpStatus, Inject, Injectable } from '@nestjs/common';

import { CONFIG, GatewayEnv } from '../common/config';
import { ApiResult } from '../common/envelope';
import { AppError, ErrorCode } from '../common/errors';
import { LatLon, encodePolyline, inBounds, round } from '../common/geo';
import { CacheService, DatasetService, Manifest } from '../common/infra';
import {
  CostingProfile,
  EngineRoute,
  OPTIMIZATION_PROVIDER,
  OptimizationProvider,
  ROUTING_PROVIDER,
  RoutingProvider
} from './providers/routing.provider';
import {
  MatrixRequestDto,
  MatrixResult,
  OptimizeRequestDto,
  OptimizeResult,
  ProfileName,
  RouteRequestDto,
  RouteResult
} from './routing.dto';

const ROUTE_TTL_S = 600;
const MAX_MATRIX_CELLS = 2500;
const MAX_LOCATIONS = 50;
const KM_WARNING = 'Turn-by-turn instructions are in English only (the routing engine has no Khmer narrative)';

type Waypoint = RouteResult['waypoints'][number];

@Injectable()
export class RoutingService {
  constructor(
    @Inject(ROUTING_PROVIDER) private readonly router: RoutingProvider,
    @Inject(OPTIMIZATION_PROVIDER) private readonly optimizer: OptimizationProvider,
    private readonly dataset: DatasetService,
    private readonly cache: CacheService,
    @Inject(CONFIG) private readonly config: GatewayEnv
  ) {}

  /** The profile as shipped with the active graph; ETA_FACTOR_* env settings override eta_factor. */
  async profile(name: ProfileName): Promise<{ profile: CostingProfile; manifest: Manifest }> {
    const manifest = await this.dataset.manifest();
    const p = manifest.routing?.profiles?.[name];
    if (!p) {
      throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, ErrorCode.DATASET_UNAVAILABLE, `The active dataset has no '${name}' routing profile`);
    }
    const override = name === 'car' ? this.config.ETA_FACTOR_CAR : this.config.ETA_FACTOR_MOTORCYCLE;
    return {
      manifest,
      profile: { name, costing: p.costing, costingOptions: p.costing_options ?? {}, etaFactor: override ?? p.eta_factor ?? 1 }
    };
  }

  private checkCoverage(manifest: Manifest, points: { p: LatLon; field: string }[]) {
    const outside = points.filter(x => !inBounds(x.p, manifest.tiles.bounds, 0.1));
    if (outside.length) {
      throw new AppError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.OUT_OF_COVERAGE,
        `${outside[0].field} is outside the ${manifest.region_name ?? manifest.region} map`,
        outside.map(x => ({ field: x.field, errors: ['outside the map coverage'] }))
      );
    }
  }

  async route(dto: RouteRequestDto): Promise<ApiResult<RouteResult>> {
    const waypoints: Waypoint[] = [];
    const fields: string[] = [];
    if (dto.driverLocation) {
      waypoints.push({ role: 'driver', lat: dto.driverLocation.lat, lon: dto.driverLocation.lon });
      fields.push('driverLocation');
    }
    if (dto.pickup) {
      waypoints.push({ role: 'pickup', lat: dto.pickup.lat, lon: dto.pickup.lon });
      fields.push('pickup');
    }
    dto.stops.forEach((s, i) => {
      waypoints.push({ role: 'stop', lat: s.lat, lon: s.lon, ...(s.id ? { id: s.id } : {}) });
      fields.push(`stops.${i}`);
    });
    if (waypoints.length < 2) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.VALIDATION_FAILED, 'A route needs at least two points (driverLocation, pickup and/or stops)', [
        { field: 'stops', errors: ['add a driverLocation or pickup, or a second stop'] }
      ]);
    }
    const { profile, manifest } = await this.profile(dto.profile);
    this.checkCoverage(manifest, waypoints.map((w, i) => ({ p: w, field: fields[i] })));

    const key = CacheService.key('route', manifest.version, [
      dto.profile,
      profile.etaFactor,
      dto.instructions,
      dto.geometryFormat,
      waypoints.map(w => [round(w.lat), round(w.lon)])
    ]);
    const [engine, cached] = await this.cache.wrap('route', key, ROUTE_TTL_S, () =>
      this.router.route(waypoints, profile, { instructions: dto.instructions })
    );
    const result = this.toRouteResult(engine, profile, waypoints, dto.geometryFormat, dto.instructions);
    return new ApiResult(result, {
      datasetVersion: manifest.version,
      cached,
      ...(dto.language === 'km' && dto.instructions ? { warnings: [KM_WARNING] } : {})
    });
  }

  async matrix(dto: MatrixRequestDto): Promise<ApiResult<MatrixResult>> {
    const cells = dto.sources.length * dto.destinations.length;
    if (cells > MAX_MATRIX_CELLS) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.TOO_MANY_LOCATIONS, `sources × destinations is ${cells}; the limit is ${MAX_MATRIX_CELLS}`);
    }
    const { profile, manifest } = await this.profile(dto.profile);
    this.checkCoverage(manifest, [
      ...dto.sources.map((p, i) => ({ p, field: `sources.${i}` })),
      ...dto.destinations.map((p, i) => ({ p, field: `destinations.${i}` }))
    ]);
    const m = await this.router.matrix(dto.sources, dto.destinations, profile);
    return new ApiResult(
      {
        profile: dto.profile,
        etaFactor: profile.etaFactor,
        distancesM: m.distancesM,
        durationsS: m.durationsS.map(row => row.map(s => (s == null ? null : Math.round(s * profile.etaFactor))))
      },
      { datasetVersion: manifest.version, cached: false }
    );
  }

  async optimize(dto: OptimizeRequestDto): Promise<ApiResult<OptimizeResult>> {
    if (!dto.jobs.length && !dto.shipments.length) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.VALIDATION_FAILED, 'Give at least one job or shipment', [
        { field: 'jobs', errors: ['jobs and shipments are both empty'] }
      ]);
    }
    const ids = [...dto.jobs.map(j => j.id), ...dto.shipments.map(s => s.id)];
    const dup = ids.find((id, i) => ids.indexOf(id) !== i);
    if (dup) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.VALIDATION_FAILED, `Duplicate id '${dup}' in jobs/shipments`, [
        { field: 'id', errors: [`'${dup}' is used more than once`] }
      ]);
    }
    const { profile, manifest } = await this.profile(dto.profile);

    // Unique locations (5 dp ≈ 1 m) → matrix indexes. Shared pickups cost one matrix row.
    const locations: LatLon[] = [];
    const indexOf = new Map<string, number>();
    const fieldsByIndex: string[] = [];
    const loc = (p: LatLon, field: string) => {
      const k = `${round(p.lat)},${round(p.lon)}`;
      let i = indexOf.get(k);
      if (i === undefined) {
        i = locations.length;
        indexOf.set(k, i);
        locations.push({ lat: p.lat, lon: p.lon });
        fieldsByIndex.push(field);
      }
      return i;
    };
    const startIndex = loc(dto.vehicle.start, 'vehicle.start');
    const endIndex = dto.vehicle.end ? loc(dto.vehicle.end, 'vehicle.end') : undefined;
    const jobs = dto.jobs.map((j, n) => ({ id: n + 1, index: loc(j.location, `jobs.${n}.location`), serviceS: j.serviceS }));
    const shipments = dto.shipments.map((s, n) => ({
      id: dto.jobs.length + n + 1,
      pickup: { index: loc(s.pickup.location, `shipments.${n}.pickup.location`), serviceS: s.pickup.serviceS },
      delivery: { index: loc(s.delivery.location, `shipments.${n}.delivery.location`), serviceS: s.delivery.serviceS }
    }));
    if (locations.length > MAX_LOCATIONS) {
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ErrorCode.TOO_MANY_LOCATIONS, `${locations.length} distinct locations; the limit is ${MAX_LOCATIONS}`);
    }
    this.checkCoverage(manifest, locations.map((p, i) => ({ p, field: fieldsByIndex[i] })));

    const m = await this.router.matrix(locations, locations, profile);
    // Count missing connections per location (row + column). A location cut off from the rest
    // misses at least n-1; the others miss only the connections to it.
    const missing = locations.map(() => 0);
    m.durationsS.forEach((row, i) =>
      row.forEach((v, j) => {
        if (v == null && i !== j) {
          missing[i]++;
          missing[j]++;
        }
      })
    );
    if (missing.some(c => c > 0)) {
      const isolated = missing.map((c, i) => (c >= locations.length - 1 ? i : -1)).filter(i => i >= 0);
      const fields = (isolated.length ? isolated : missing.map((c, i) => (c ? i : -1)).filter(i => i >= 0)).map(i => fieldsByIndex[i]);
      throw new AppError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        ErrorCode.UNREACHABLE_LOCATION,
        `No road connection for ${fields.join(', ')}`,
        fields.map(field => ({ field, errors: ['not connected to the other locations by road'] }))
      );
    }

    const out = await this.optimizer.solve({
      profile: dto.profile,
      durations: m.durationsS.map(r => r.map(v => Math.round(v ?? 0))),
      distances: m.distancesM.map(r => r.map(v => Math.round(v ?? 0))),
      vehicle: { startIndex, endIndex, capacity: dto.vehicle.capacity },
      jobs,
      shipments
    });

    const externalId = (id?: number) => (id === undefined ? null : id <= dto.jobs.length ? dto.jobs[id - 1].id : dto.shipments[id - dto.jobs.length - 1].id);
    const stops = out.steps.map(s => ({
      type: s.type,
      id: externalId(s.id),
      lat: locations[s.index].lat,
      lon: locations[s.index].lon,
      arrivalS: Math.round(s.travelS * profile.etaFactor + (s.arrivalS - s.travelS)),
      distanceM: s.distanceM,
      serviceS: s.serviceS
    }));
    const unassigned = out.unassigned.map(u => ({ id: externalId(u.id)!, type: u.type }));

    // The road route through the stops in the chosen order (consecutive duplicates merged).
    const path: Waypoint[] = [];
    for (const s of stops) {
      const last = path[path.length - 1];
      if (last && round(last.lat) === round(s.lat) && round(last.lon) === round(s.lon)) continue;
      path.push({ role: s.type === 'start' ? 'driver' : s.type === 'pickup' ? 'pickup' : 'stop', lat: s.lat, lon: s.lon, ...(s.id ? { id: s.id } : {}) });
    }
    let route: RouteResult | null = null;
    if (path.length >= 2) {
      const engine = await this.router.route(path, profile, { instructions: dto.instructions });
      route = this.toRouteResult(engine, profile, path, dto.geometryFormat, dto.instructions);
    }
    const serviceS = stops.reduce((a, s) => a + s.serviceS, 0);
    const drivingS = route ? route.durationS : 0;
    return new ApiResult(
      {
        profile: dto.profile,
        stops,
        unassigned,
        summary: { distanceM: route?.distanceM ?? 0, durationS: drivingS + serviceS, drivingS, serviceS },
        route
      },
      { datasetVersion: manifest.version, cached: false, ...(dto.language === 'km' && dto.instructions ? { warnings: [KM_WARNING] } : {}) }
    );
  }

  private toRouteResult(
    engine: EngineRoute,
    profile: CostingProfile,
    waypoints: Waypoint[],
    format: 'polyline6' | 'geojson',
    instructions: boolean
  ): RouteResult {
    const f = profile.etaFactor;
    const coords: [number, number][] = [];
    engine.legs.forEach((leg, i) => coords.push(...(i === 0 ? leg.shape : leg.shape.slice(1))));
    return {
      profile: profile.name as ProfileName,
      distanceM: engine.distanceM,
      durationS: Math.round(engine.durationS * f),
      etaFactor: f,
      geometry: format === 'geojson' ? { format, value: { type: 'LineString', coordinates: coords } } : { format, value: encodePolyline(coords, 6) },
      waypoints,
      legs: engine.legs.map((leg, i) => ({
        from: i,
        to: i + 1,
        distanceM: leg.distanceM,
        durationS: Math.round(leg.durationS * f),
        ...(instructions ? { steps: leg.steps.map(s => ({ ...s, durationS: Math.round(s.durationS * f) })) } : {})
      }))
    };
  }
}
