import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import Redis from 'ioredis';
import { Pool } from 'pg';

import { ApiKeyGuard } from '../auth/api-key.guard';
import { ApiKeyStore } from '../auth/api-keys';
import { CONFIG, GatewayEnv } from '../common/config';
import { DatasetService, InfraModule, PG_POOL, REDIS } from '../common/infra';
import { MetricsController } from '../common/observability';
import { Upstream } from '../common/upstream';
import { GeocodingController } from '../geocoding/geocoding.controller';
import { GeocodingService } from '../geocoding/geocoding.service';
import { PlaceIndexRepository } from '../geocoding/place-index.repository';
import { GEOCODING_PROVIDER, GeocodingProvider } from '../geocoding/providers/geocoding.provider';
import { NominatimAdapter } from '../geocoding/providers/nominatim.adapter';
import { HEALTH_PROBES, HealthController, Probe } from '../health/health';
import { MapController, MapService, STYLES_UPSTREAM } from '../map/map.controller';
import {
  OPTIMIZATION_PROVIDER,
  OptimizationProvider,
  ROUTING_PROVIDER,
  RoutingProvider
} from '../routing/providers/routing.provider';
import { ValhallaAdapter } from '../routing/providers/valhalla.adapter';
import { VroomAdapter } from '../routing/providers/vroom.adapter';
import { RoutingController } from '../routing/routing.controller';
import { RoutingService } from '../routing/routing.service';
import { FreshnessMetrics } from './freshness.metrics';

const MARTIN = Symbol('MARTIN');

/**
 * map-api-gateway. Engines sit behind GeocodingProvider / RoutingProvider / OptimizationProvider,
 * so an engine can be replaced by writing another adapter; controllers only see domain types.
 */
@Module({})
export class GatewayModule {
  static forRoot(config: GatewayEnv): DynamicModule {
    const t = config.UPSTREAM_TIMEOUT_MS;
    return {
      module: GatewayModule,
      imports: [InfraModule.forRoot(config), TerminusModule.forRoot({ logger: false })],
      controllers: [MapController, GeocodingController, RoutingController, HealthController, MetricsController],
      providers: [
        { provide: APP_GUARD, useClass: ApiKeyGuard },
        ApiKeyStore,
        PlaceIndexRepository,
        MapService,
        GeocodingService,
        RoutingService,
        FreshnessMetrics,
        { provide: GEOCODING_PROVIDER, useValue: new NominatimAdapter(new Upstream('nominatim', config.NOMINATIM_URL, { timeoutMs: t })) },
        { provide: ROUTING_PROVIDER, useValue: new ValhallaAdapter(new Upstream('valhalla', config.VALHALLA_URL, { timeoutMs: t })) },
        {
          provide: OPTIMIZATION_PROVIDER,
          useValue: new VroomAdapter(new Upstream('vroom', config.VROOM_URL, { timeoutMs: t }), config.OPTIMIZATION_TIMEOUT_MS)
        },
        { provide: STYLES_UPSTREAM, useValue: new Upstream('edge', config.STYLES_INDEX_URL, { timeoutMs: 3000 }) },
        { provide: MARTIN, useValue: new Upstream('martin', config.MARTIN_URL, { timeoutMs: 3000 }) },
        {
          provide: HEALTH_PROBES,
          inject: [PG_POOL, REDIS, DatasetService, GEOCODING_PROVIDER, ROUTING_PROVIDER, OPTIMIZATION_PROVIDER, MARTIN, CONFIG],
          useFactory: (
            pool: Pool,
            redis: Redis,
            dataset: DatasetService,
            geocoder: GeocodingProvider,
            router: RoutingProvider,
            optimizer: OptimizationProvider,
            martin: Upstream
          ): Probe[] => [
            { key: 'database', check: async () => void (await pool.query('SELECT 1')) },
            { key: 'redis', check: async () => void (await redis.ping()) },
            { key: 'dataset', check: async () => ({ version: (await dataset.manifest()).version }) },
            {
              key: 'nominatim',
              check: async () => {
                const s = await geocoder.status();
                if (!s.ok) throw new Error(s.detail ?? 'not ready');
                return { dataUpdated: s.dataUpdated };
              }
            },
            { key: 'valhalla', check: async () => ({ version: (await router.status()).version }) },
            { key: 'vroom', check: async () => ({ version: (await optimizer.status()).version }) },
            { key: 'martin', check: async () => void (await martin.get<unknown>('/health')) }
          ]
        }
      ]
    };
  }
}
