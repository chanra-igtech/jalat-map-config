import { Controller, Get, Inject } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { HealthCheck, HealthCheckService, HealthIndicatorService } from '@nestjs/terminus';

import { RawResponse } from '../common/envelope';

/** A named dependency probe: resolves (optionally with details) when up, throws when down. */
export interface Probe {
  key: string;
  check: () => Promise<Record<string, unknown> | void>;
}
export const HEALTH_PROBES = Symbol('HEALTH_PROBES');

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms))]);

/**
 * /health/live: the process is up (container health check; never fails because of a dependency).
 * /health:      readiness, every dependency probed (503 with details when one is down).
 * Not under /api, so the public edge does not route it.
 */
@ApiExcludeController()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicators: HealthIndicatorService,
    @Inject(HEALTH_PROBES) private readonly probes: Probe[]
  ) {}

  @Get('live')
  @RawResponse()
  live() {
    return { status: 'ok' };
  }

  @Get()
  @RawResponse()
  @HealthCheck()
  ready() {
    return this.health.check(
      this.probes.map(p => async () => {
        const session = this.indicators.check(p.key);
        try {
          const details = await withTimeout(p.check(), 3000);
          return session.up(details ?? {});
        } catch (e) {
          return session.down({ message: (e as Error).message });
        }
      })
    );
  }
}
