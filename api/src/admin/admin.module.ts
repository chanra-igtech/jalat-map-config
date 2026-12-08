import { DynamicModule, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { TerminusModule } from '@nestjs/terminus';
import Redis from 'ioredis';
import { Pool } from 'pg';

import { ApiKeyStore } from '../auth/api-keys';
import { AdminEnv } from '../common/config';
import { DatasetService, InfraModule, PG_POOL, REDIS } from '../common/infra';
import { MetricsController } from '../common/observability';
import { HEALTH_PROBES, HealthController, Probe } from '../health/health';
import { AdminTokenGuard, ApiKeysController, DatasetsController } from './admin.controllers';

/** The admin service owns the api schema: it creates it (idempotently) at start. */
@Injectable()
class SchemaInit implements OnModuleInit {
  constructor(private readonly keys: ApiKeyStore) {}

  async onModuleInit() {
    await this.keys.ensureSchema();
  }
}

/** map-admin-service: internal network only. API keys, datasets, pipeline history. */
@Module({})
export class AdminModule {
  static forRoot(config: AdminEnv): DynamicModule {
    return {
      module: AdminModule,
      imports: [InfraModule.forRoot(config), TerminusModule.forRoot({ logger: false })],
      controllers: [ApiKeysController, DatasetsController, HealthController, MetricsController],
      providers: [
        { provide: APP_GUARD, useClass: AdminTokenGuard },
        ApiKeyStore,
        SchemaInit,
        {
          provide: HEALTH_PROBES,
          inject: [PG_POOL, REDIS, DatasetService],
          useFactory: (pool: Pool, redis: Redis, dataset: DatasetService): Probe[] => [
            { key: 'database', check: async () => void (await pool.query('SELECT 1 FROM api.keys LIMIT 1')) },
            { key: 'redis', check: async () => void (await redis.ping()) },
            { key: 'dataset', check: async () => ({ version: (await dataset.manifest()).version }) }
          ]
        }
      ]
    };
  }
}
