import { Inject, Injectable } from '@nestjs/common';
import { createHmac, randomBytes } from 'crypto';
import Redis from 'ioredis';
import { Pool } from 'pg';

import { CONFIG, CommonEnv } from '../common/config';
import { PG_POOL, REDIS } from '../common/infra';

export const SCOPES = ['map', 'geocoding', 'routing', 'optimization'] as const;
export type Scope = (typeof SCOPES)[number];

export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  rateLimitPerMinute: number;
  allowedOrigins: string[] | null;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

/** Owned by the admin service, which creates it at start; the gateway only reads it. */
export const API_KEYS_SCHEMA = `
CREATE SCHEMA IF NOT EXISTS api;
CREATE TABLE IF NOT EXISTS api.keys (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  prefix                text NOT NULL,                 -- first characters, to recognise a key in lists
  key_hash              text NOT NULL UNIQUE,          -- HMAC-SHA256(pepper, key), hex; the key itself is never stored
  scopes                text[] NOT NULL CHECK (scopes <@ ARRAY['map','geocoding','routing','optimization']),
  rate_limit_per_minute integer NOT NULL DEFAULT 600 CHECK (rate_limit_per_minute > 0),
  allowed_origins       text[],                        -- browser keys: only these Origins may use the key
  created_at            timestamptz NOT NULL DEFAULT now(),
  expires_at            timestamptz,
  revoked_at            timestamptz,
  last_used_at          timestamptz
);`;

const COLUMNS = `id, name, prefix, scopes, rate_limit_per_minute, allowed_origins, created_at, expires_at, revoked_at, last_used_at`;

type Row = {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  rate_limit_per_minute: number;
  allowed_origins: string[] | null;
  created_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  last_used_at: Date | null;
};

const toRecord = (r: Row): ApiKeyRecord => ({
  id: r.id,
  name: r.name,
  prefix: r.prefix,
  scopes: r.scopes,
  rateLimitPerMinute: r.rate_limit_per_minute,
  allowedOrigins: r.allowed_origins,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at?.toISOString() ?? null,
  revokedAt: r.revoked_at?.toISOString() ?? null,
  lastUsedAt: r.last_used_at?.toISOString() ?? null
});

const CACHE_TTL_S = 60;

/** API keys: generation, hashing, lookup (Redis-cached), rate counting. */
@Injectable()
export class ApiKeyStore {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: CommonEnv
  ) {}

  static generate(): string {
    return 'jmk_' + randomBytes(24).toString('base64url');
  }

  hash(key: string): string {
    return createHmac('sha256', this.config.API_KEY_PEPPER).update(key).digest('hex');
  }

  private cacheKey(hash: string) {
    return `apikey:${hash}`;
  }

  /** The key's record, or null if unknown. Cached for a minute; the admin service evicts on change. */
  async findByKey(key: string): Promise<ApiKeyRecord | null> {
    const hash = this.hash(key);
    try {
      const hit = await this.redis.get(this.cacheKey(hash));
      if (hit !== null) return hit === 'none' ? null : (JSON.parse(hit) as ApiKeyRecord);
    } catch {
      /* Redis down: fall through to the database */
    }
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM api.keys WHERE key_hash = $1`, [hash]);
    const record = rows[0] ? toRecord(rows[0]) : null;
    this.redis.set(this.cacheKey(hash), record ? JSON.stringify(record) : 'none', 'EX', CACHE_TTL_S).catch(() => undefined);
    return record;
  }

  /**
   * Fixed one-minute window per key. Returns the count in the current window and the seconds left,
   * or null when Redis is unavailable (the request is then let through: fail open).
   */
  async countRequest(keyId: string): Promise<{ count: number; resetSeconds: number } | null> {
    const now = Date.now();
    const window = Math.floor(now / 60_000);
    const k = `ratelimit:${keyId}:${window}`;
    try {
      const [[, count]] = (await this.redis.multi().incr(k).expire(k, 70).exec()) as [[Error | null, number]];
      return { count, resetSeconds: Math.ceil(((window + 1) * 60_000 - now) / 1000) };
    } catch {
      return null;
    }
  }

  /** Records use at most every 5 minutes per key, so lookups stay read-only on the hot path. */
  async touch(keyId: string): Promise<void> {
    try {
      const fresh = await this.redis.set(`apikey-touch:${keyId}`, '1', 'EX', 300, 'NX');
      if (fresh) await this.pool.query('UPDATE api.keys SET last_used_at = now() WHERE id = $1', [keyId]);
    } catch {
      /* best effort */
    }
  }

  // --- admin operations -------------------------------------------------------------------

  async ensureSchema(): Promise<void> {
    await this.pool.query(API_KEYS_SCHEMA);
  }

  async create(input: {
    name: string;
    scopes: Scope[];
    rateLimitPerMinute?: number;
    allowedOrigins?: string[] | null;
    expiresAt?: string | null;
  }): Promise<{ key: string; record: ApiKeyRecord }> {
    const key = ApiKeyStore.generate();
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO api.keys (name, prefix, key_hash, scopes, rate_limit_per_minute, allowed_origins, expires_at)
       VALUES ($1, $2, $3, $4, coalesce($5, 600), $6, $7) RETURNING ${COLUMNS}`,
      [
        input.name,
        key.slice(0, 10),
        this.hash(key),
        input.scopes,
        input.rateLimitPerMinute ?? null,
        input.allowedOrigins?.length ? input.allowedOrigins : null,
        input.expiresAt ?? null
      ]
    );
    return { key, record: toRecord(rows[0]) };
  }

  async list(): Promise<ApiKeyRecord[]> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM api.keys ORDER BY created_at DESC`);
    return rows.map(toRecord);
  }

  async get(id: string): Promise<ApiKeyRecord | null> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM api.keys WHERE id = $1`, [id]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async update(
    id: string,
    patch: Partial<{ name: string; scopes: Scope[]; rateLimitPerMinute: number; allowedOrigins: string[] | null; expiresAt: string | null }>
  ): Promise<ApiKeyRecord | null> {
    const sets: string[] = [];
    const args: unknown[] = [id];
    const set = (column: string, value: unknown) => {
      args.push(value);
      sets.push(`${column} = $${args.length}`);
    };
    if (patch.name !== undefined) set('name', patch.name);
    if (patch.scopes !== undefined) set('scopes', patch.scopes);
    if (patch.rateLimitPerMinute !== undefined) set('rate_limit_per_minute', patch.rateLimitPerMinute);
    if (patch.allowedOrigins !== undefined) set('allowed_origins', patch.allowedOrigins?.length ? patch.allowedOrigins : null);
    if (patch.expiresAt !== undefined) set('expires_at', patch.expiresAt);
    if (!sets.length) return this.get(id);
    const { rows } = await this.pool.query<Row & { key_hash: string }>(
      `UPDATE api.keys SET ${sets.join(', ')} WHERE id = $1 RETURNING ${COLUMNS}, key_hash`,
      args
    );
    if (!rows[0]) return null;
    await this.evict(rows[0].key_hash);
    return toRecord(rows[0]);
  }

  async revoke(id: string): Promise<ApiKeyRecord | null> {
    const { rows } = await this.pool.query<Row & { key_hash: string }>(
      `UPDATE api.keys SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1 RETURNING ${COLUMNS}, key_hash`,
      [id]
    );
    if (!rows[0]) return null;
    await this.evict(rows[0].key_hash);
    return toRecord(rows[0]);
  }

  /** Changes take effect at once: the gateway's cached copy is deleted. */
  private async evict(hash: string): Promise<void> {
    await this.redis.del(this.cacheKey(hash)).catch(() => undefined);
  }
}
