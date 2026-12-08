import { Controller, Get, Header, LoggerService } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { WinstonModule } from 'nest-winston';
import { Counter, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import * as winston from 'winston';

import { RawResponse } from './envelope';

/** JSON lines on stdout: one object per log event, ready for Loki / docker logs. */
export function createLogger(level: string, service: string): LoggerService {
  return WinstonModule.createLogger({
    level,
    defaultMeta: { service },
    format: winston.format.combine(winston.format.timestamp(), winston.format.errors({ stack: true }), winston.format.json()),
    transports: [new winston.transports.Console()]
  });
}

export const registry = new Registry();
collectDefaultMetrics({ register: registry });

export const httpDuration = new Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP requests handled, by route template and status',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry]
});

export const upstreamDuration = new Histogram({
  name: 'upstream_request_duration_seconds',
  help: 'Calls to the map engines, by engine and outcome (ok, http_4xx, http_5xx, timeout, error, open)',
  labelNames: ['upstream', 'outcome'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20],
  registers: [registry]
});

export const cacheRequests = new Counter({
  name: 'cache_requests_total',
  help: 'Response cache lookups, by cache and result (hit, miss, error)',
  labelNames: ['cache', 'result'],
  registers: [registry]
});

const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Request id (incoming X-Request-Id or a new UUID, echoed back), access log and HTTP metrics.
 * The access log has the path without the query string: geocoding queries can contain addresses.
 */
export function requestMiddleware(logger: LoggerService) {
  return (req: Request & { id?: string; apiKeyId?: string }, res: Response, next: NextFunction) => {
    const incoming = req.header('x-request-id');
    req.id = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', req.id);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : 'unmatched';
      httpDuration.labels(req.method, route, String(res.statusCode)).observe(seconds);
      if (route === '/metrics' || route.startsWith('/health')) return;
      logger.log(
        {
          message: 'request',
          requestId: req.id,
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ms: Math.round(seconds * 1000),
          apiKeyId: req.apiKeyId
        },
        'Http'
      );
    });
    next();
  };
}

/** Prometheus scrape endpoint. Not routed by the public edge (only /api/ is). */
@ApiExcludeController()
@Controller('metrics')
export class MetricsController {
  @Get()
  @RawResponse()
  @Header('Content-Type', registry.contentType)
  metrics(): Promise<string> {
    return registry.metrics();
  }
}
