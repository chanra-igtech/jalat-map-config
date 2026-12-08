import { Body, Controller, Get, LoggerService, Module, Post } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { ApiKeyGuard, RequireScope } from '../src/auth/api-key.guard';
import { ApiKeyRecord, ApiKeyStore } from '../src/auth/api-keys';
import { createApp } from '../src/common/bootstrap';
import { ApiResult } from '../src/common/envelope';
import { LatLonDto } from '../src/common/geo';

const key = (over: Partial<ApiKeyRecord>): ApiKeyRecord => ({
  id: 'k1', name: 't', prefix: 'jmk_', scopes: ['routing'], rateLimitPerMinute: 2, allowedOrigins: null,
  createdAt: '', expiresAt: null, revokedAt: null, lastUsedAt: null, ...over
});
const KEYS: Record<string, ApiKeyRecord> = {
  good: key({ id: 'good', rateLimitPerMinute: 1000 }),
  limited: key({ id: 'limited', rateLimitPerMinute: 2 }),
  geocodingOnly: key({ id: 'geo', scopes: ['geocoding'] }),
  revoked: key({ id: 'rev', revokedAt: '2026-01-01T00:00:00Z' }),
  expired: key({ id: 'exp', expiresAt: '2020-01-01T00:00:00Z' }),
  browser: key({ id: 'web', rateLimitPerMinute: 1000, allowedOrigins: ['https://maps.jalat.com'] })
};
const counts = new Map<string, number>();
const fakeStore = {
  findByKey: async (k: string) => KEYS[k] ?? null,
  countRequest: async (id: string) => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
    return { count: counts.get(id)!, resetSeconds: 42 };
  },
  touch: async () => undefined
};

@Controller({ path: 'test', version: '1' })
class TestController {
  @Post('points')
  @RequireScope('routing')
  points(@Body() body: LatLonDto) {
    return new ApiResult({ echo: body }, { datasetVersion: 'v1' });
  }

  @Get('public')
  open() {
    return { ok: true };
  }

  @Get('boom')
  @RequireScope('routing')
  boom() {
    throw new Error('secret internal detail');
  }
}

@Module({
  controllers: [TestController],
  providers: [{ provide: APP_GUARD, useClass: ApiKeyGuard }, { provide: ApiKeyStore, useValue: fakeStore }]
})
class TestModule {}

const silent: LoggerService = { log() {}, error() {}, warn() {} };

describe('HTTP contract (envelope, errors, API keys)', () => {
  let app: NestExpressApplication;
  beforeAll(async () => {
    app = await createApp({
      module: TestModule,
      config: { SWAGGER_ENABLED: false, PORT: 0 } as any,
      logger: silent,
      prefix: 'api',
      cors: true,
      swagger: { title: 't', description: '', path: 'api/docs', apiKey: true }
    });
    await app.init();
  });
  afterAll(() => app.close());
  const http = () => request(app.getHttpServer());

  it('success envelope with meta and an echoed request id', async () => {
    const r = await http().post('/api/v1/test/points').set('x-api-key', 'good').set('x-request-id', 'abc-123').send({ lat: 11.5, lon: 104.9 });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ statusCode: 201, message: 'OK', data: { echo: { lat: 11.5, lon: 104.9 } }, meta: { requestId: 'abc-123', datasetVersion: 'v1' } });
    expect(r.headers['x-request-id']).toBe('abc-123');
    expect(r.headers['x-ratelimit-limit']).toBe('1000');
  });

  it('a malformed request id is replaced by a UUID', async () => {
    const r = await http().get('/api/v1/test/public').set('x-request-id', 'bad id with spaces');
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    [undefined, 401, 'UNAUTHORIZED'],
    ['nope', 401, 'INVALID_API_KEY'],
    ['revoked', 401, 'INVALID_API_KEY'],
    ['expired', 401, 'INVALID_API_KEY'],
    ['geocodingOnly', 403, 'SCOPE_MISSING']
  ])('key %s → %i %s', async (k, status, errorCode) => {
    const req = http().post('/api/v1/test/points').send({ lat: 1, lon: 1 });
    if (k) req.set('x-api-key', k);
    const r = await req;
    expect(r.status).toBe(status);
    expect(r.body).toMatchObject({ statusCode: status, errorCode });
    expect(r.body.requestId).toBeTruthy();
  });

  it('browser keys work only from their origins', async () => {
    const ok = await http().post('/api/v1/test/points').set('x-api-key', 'browser').set('Origin', 'https://maps.jalat.com').send({ lat: 1, lon: 1 });
    expect(ok.status).toBe(201);
    const bad = await http().post('/api/v1/test/points').set('x-api-key', 'browser').set('Origin', 'https://evil.example').send({ lat: 1, lon: 1 });
    expect(bad.body.errorCode).toBe('ORIGIN_NOT_ALLOWED');
    const none = await http().post('/api/v1/test/points').set('x-api-key', 'browser').send({ lat: 1, lon: 1 });
    expect(none.status).toBe(403);
  });

  it('validation → 422 with per-field details; unknown fields refused', async () => {
    const r = await http().post('/api/v1/test/points').set('x-api-key', 'good').send({ lat: 200, lon: 'x', extra: 1 });
    expect(r.status).toBe(422);
    expect(r.body.errorCode).toBe('VALIDATION_FAILED');
    expect(r.body.details.map((d: any) => d.field).sort()).toEqual(['extra', 'lat', 'lon']);
  });

  it('rate limit → 429 with Retry-After', async () => {
    const send = () => http().post('/api/v1/test/points').set('x-api-key', 'limited').send({ lat: 1, lon: 1 });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const r = await send();
    expect(r.status).toBe(429);
    expect(r.body.errorCode).toBe('RATE_LIMITED');
    expect(r.headers['retry-after']).toBe('42');
    expect(r.headers['x-ratelimit-remaining']).toBe('0');
  });

  it('unexpected errors → 500 without internals', async () => {
    const r = await http().get('/api/v1/test/boom').set('x-api-key', 'good');
    expect(r.status).toBe(500);
    expect(r.body).toMatchObject({ statusCode: 500, errorCode: 'INTERNAL_ERROR', message: 'Internal server error' });
    expect(JSON.stringify(r.body)).not.toContain('secret');
  });

  it('unknown route → 404 envelope', async () => {
    const r = await http().get('/api/v1/nope');
    expect(r.status).toBe(404);
    expect(r.body.errorCode).toBe('NOT_FOUND');
  });

  it('CORS preflight allows the API key header', async () => {
    const r = await http().options('/api/v1/test/points').set('Origin', 'https://maps.jalat.com').set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'x-api-key,content-type');
    expect(r.status).toBe(204);
    expect(r.headers['access-control-allow-headers']).toMatch(/x-api-key/);
  });
});
