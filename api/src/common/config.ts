import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  MinLength,
  validateSync
} from 'class-validator';

const bool = () => Transform(({ value }) => (typeof value === 'string' ? value === 'true' : value));
const url = () => IsUrl({ require_tld: false, require_protocol: true });

/** Settings shared by the gateway and the admin service. */
export class CommonEnv {
  @IsIn(['development', 'production', 'test'])
  NODE_ENV: string = 'production';

  @IsIn(['error', 'warn', 'info', 'debug'])
  LOG_LEVEL: string = 'info';

  /** Region served (directory under MAP_DATA_DIR). */
  @IsString()
  REGION: string = 'cambodia';

  @IsString()
  MAP_DATA_DIR: string = '/map-data';

  @IsString()
  @MinLength(10)
  DATABASE_URL: string;

  /** Replaces the password in DATABASE_URL (so the URL can stay in plain config and the password in a secret). */
  @IsOptional()
  @IsString()
  DATABASE_PASSWORD?: string;

  @IsString()
  @MinLength(8)
  REDIS_URL: string;

  /** Secret mixed into API-key hashes (HMAC-SHA256). Changing it invalidates every key. */
  @IsString()
  @MinLength(16)
  API_KEY_PEPPER: string;

  @bool()
  @IsBoolean()
  SWAGGER_ENABLED: boolean = true;

  /** When both are set, the Swagger UI needs HTTP basic auth. */
  @IsOptional()
  @IsString()
  SWAGGER_USER?: string;

  @IsOptional()
  @IsString()
  SWAGGER_PASSWORD?: string;
}

export class GatewayEnv extends CommonEnv {
  @Type(() => Number)
  @IsInt()
  PORT: number = 3000;

  /** Public base URL of the edge (tiles, styles): used in metadata responses. */
  @url()
  PUBLIC_URL: string;

  /** The edge's style list, read from inside the network. */
  @url()
  STYLES_INDEX_URL: string = 'http://nginx:8080/styles/index.json';

  @url()
  NOMINATIM_URL: string = 'http://nominatim:8080';

  @url()
  VALHALLA_URL: string = 'http://valhalla:8002';

  @url()
  VROOM_URL: string = 'http://vroom:3000';

  @url()
  MARTIN_URL: string = 'http://martin:3000';

  /** ISO country codes Nominatim searches are limited to. */
  @IsString()
  GEOCODER_COUNTRY_CODES: string = 'kh';

  @Type(() => Number)
  @IsInt()
  @Min(500)
  @Max(60000)
  UPSTREAM_TIMEOUT_MS: number = 10000;

  /** VROOM solves can take up to its own time limit; give it longer. */
  @Type(() => Number)
  @IsInt()
  @Min(1000)
  @Max(120000)
  OPTIMIZATION_TIMEOUT_MS: number = 20000;

  @bool()
  @IsBoolean()
  CACHE_ENABLED: boolean = true;

  /** Overrides the dataset's eta_factor (duration multiplier) per profile, e.g. 1.25. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(3)
  ETA_FACTOR_CAR?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(3)
  ETA_FACTOR_MOTORCYCLE?: number;
}

export class AdminEnv extends CommonEnv {
  @Type(() => Number)
  @IsInt()
  PORT: number = 3001;

  /** Bearer token for every admin endpoint. */
  @IsString()
  @MinLength(24)
  ADMIN_TOKEN: string;
}

/**
 * Validates process.env against `cls`; throws with the list of problems if invalid.
 * `NAME_FILE=/run/secrets/x` reads NAME from that file (Docker secrets); NAME itself wins if set.
 */
export function loadConfig<T extends object>(cls: new () => T, env: NodeJS.ProcessEnv = process.env): T {
  const raw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v !== '') raw[k] = v;
  for (const [k, path] of Object.entries(raw)) {
    const name = k.endsWith('_FILE') ? k.slice(0, -5) : undefined;
    if (!name || raw[name] !== undefined) continue;
    try {
      raw[name] = readFileSync(String(path), 'utf8').replace(/\r?\n$/, '');
    } catch (e) {
      throw new Error(`Invalid environment: ${k}: cannot read ${String(path)} (${(e as Error).message})`);
    }
  }
  const config = plainToInstance(cls, raw, { exposeDefaultValues: true });
  const errors = validateSync(config as object, { whitelist: false });
  if (errors.length) {
    const lines = errors.map(e => `${e.property}: ${Object.values(e.constraints ?? {}).join('; ')}`);
    lines.forEach(l => Logger.error(l, 'Config'));
    throw new Error(`Invalid environment: ${lines.join(' | ')}`);
  }
  const c = config as Partial<CommonEnv>;
  if (c.DATABASE_URL && c.DATABASE_PASSWORD) {
    const u = new URL(c.DATABASE_URL);
    u.password = encodeURIComponent(c.DATABASE_PASSWORD);
    c.DATABASE_URL = u.toString();
  }
  return config;
}

export const CONFIG = Symbol('CONFIG');
