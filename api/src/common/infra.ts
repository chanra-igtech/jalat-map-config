import {
  DynamicModule,
  Global,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Module,
  OnApplicationShutdown
} from '@nestjs/common';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import Redis from 'ioredis';
import { join } from 'path';
import { Pool } from 'pg';

import { CONFIG, CommonEnv } from './config';
import { AppError, ErrorCode } from './errors';
import { cacheRequests } from './observability';

export const PG_POOL = Symbol('PG_POOL');
export const REDIS = Symbol('REDIS');

/**
 * Response cache in Redis. Best effort: when Redis is down, requests are computed and served
 * normally. Keys include the dataset version, so a publish or rollback starts a fresh cache.
 */
@Injectable()
export class CacheService {
  private readonly log = new Logger('Cache');

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: CommonEnv & { CACHE_ENABLED?: boolean }
  ) {}

  static key(namespace: string, version: string, parts: unknown): string {
    const digest = createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 32);
    return `cache:${namespace}:${version}:${digest}`;
  }

  /** Returns [value, fromCache]. */
  async wrap<T>(namespace: string, key: string, ttlSeconds: number, compute: () => Promise<T>): Promise<[T, boolean]> {
    if (this.config.CACHE_ENABLED === false) return [await compute(), false];
    try {
      const hit = await this.redis.get(key);
      if (hit !== null) {
        cacheRequests.labels(namespace, 'hit').inc();
        return [JSON.parse(hit) as T, true];
      }
      cacheRequests.labels(namespace, 'miss').inc();
    } catch (e) {
      cacheRequests.labels(namespace, 'error').inc();
      this.log.warn(`cache read failed: ${(e as Error).message}`);
    }
    const value = await compute();
    this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds).catch(e => this.log.warn(`cache write failed: ${e.message}`));
    return [value, false];
  }
}

export interface Manifest {
  version: string;
  region: string;
  region_name?: string;
  published_at: string;
  previous_version?: string | null;
  osm_replication_timestamp: string;
  tiles: {
    bounds: [number, number, number, number];
    center: [number, number, number];
    minzoom: number;
    maxzoom: number;
    languages: string[];
    vector_layers: string[];
    tile_count: number;
    bytes: number;
  };
  routing?: {
    tool: string;
    tool_version: string;
    profiles?: Record<string, { costing: string; costing_options: Record<string, unknown>; eta_factor?: number; notes?: string }>;
  } | null;
}

/** Reads the active dataset's manifest.json, re-reading it when `active` points elsewhere. */
@Injectable()
export class DatasetService {
  private cached?: { target: string; manifest: Manifest; checkedAt: number };

  constructor(@Inject(CONFIG) private readonly config: CommonEnv) {}

  get regionDir(): string {
    return join(this.config.MAP_DATA_DIR, this.config.REGION);
  }

  async manifest(): Promise<Manifest> {
    const now = Date.now();
    if (this.cached && now - this.cached.checkedAt < 5000) return this.cached.manifest;
    try {
      const target = await fs.realpath(join(this.regionDir, 'active'));
      if (this.cached?.target !== target) {
        const manifest = JSON.parse(await fs.readFile(join(target, 'manifest.json'), 'utf8')) as Manifest;
        this.cached = { target, manifest, checkedAt: now };
      } else {
        this.cached.checkedAt = now;
      }
      return this.cached.manifest;
    } catch (e) {
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.DATASET_UNAVAILABLE,
        `No active dataset for region ${this.config.REGION}`,
        { reason: (e as Error).message }
      );
    }
  }
}

@Injectable()
class Shutdown implements OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis
  ) {}

  async onApplicationShutdown() {
    await Promise.allSettled([this.pool.end(), this.redis.quit()]);
  }
}

/** Config, Postgres, Redis, cache and dataset access, shared by every module of an app. */
@Global()
@Module({})
export class InfraModule {
  static forRoot(config: CommonEnv): DynamicModule {
    return {
      module: InfraModule,
      providers: [
        { provide: CONFIG, useValue: config },
        {
          provide: PG_POOL,
          useFactory: () =>
            new Pool({
              connectionString: config.DATABASE_URL,
              max: 10,
              idleTimeoutMillis: 30_000,
              connectionTimeoutMillis: 3_000,
              statement_timeout: 5_000,
              application_name: 'jalat-map-api'
            })
        },
        {
          provide: REDIS,
          useFactory: () => {
            const redis = new Redis(config.REDIS_URL, {
              maxRetriesPerRequest: 1,
              enableOfflineQueue: false,
              connectTimeout: 2_000,
              lazyConnect: false
            });
            // Log each distinct connection problem once, not on every reconnect attempt.
            let last = '';
            redis.on('error', (e: Error) => {
              if (e.message !== last) new Logger('Redis').warn(e.message);
              last = e.message;
            });
            redis.on('ready', () => (last = ''));
            return redis;
          }
        },
        CacheService,
        DatasetService,
        Shutdown
      ],
      exports: [CONFIG, PG_POOL, REDIS, CacheService, DatasetService]
    };
  }
}
