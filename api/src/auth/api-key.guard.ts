import { CanActivate, ExecutionContext, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';

import { AppError, ErrorCode } from '../common/errors';
import { ApiKeyRecord, ApiKeyStore, Scope } from './api-keys';

const SCOPE = 'jalat:scope';
/** The API-key scope an endpoint needs. Endpoints without it are public (health, metrics, docs). */
export const RequireScope = (scope: Scope) => SetMetadata(SCOPE, scope);

export type AuthedRequest = Request & { id?: string; apiKey?: ApiKeyRecord; apiKeyId?: string };

function requestOrigin(req: Request): string | null {
  const origin = req.header('origin');
  if (origin) return origin;
  const referer = req.header('referer');
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

/**
 * x-api-key authentication, scopes, browser-origin restriction and a per-key requests-per-minute
 * limit (Redis, shared by all gateway replicas).
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly keys: ApiKeyStore
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const scope = this.reflector.getAllAndOverride<Scope | undefined>(SCOPE, [context.getHandler(), context.getClass()]);
    if (!scope) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    const key = req.header('x-api-key');
    if (!key) throw new AppError(HttpStatus.UNAUTHORIZED, ErrorCode.UNAUTHORIZED, 'Missing x-api-key header');
    const record = key.length <= 200 ? await this.keys.findByKey(key) : null;
    const now = Date.now();
    if (!record || record.revokedAt || (record.expiresAt && Date.parse(record.expiresAt) <= now)) {
      throw new AppError(HttpStatus.UNAUTHORIZED, ErrorCode.INVALID_API_KEY, 'Invalid, revoked or expired API key');
    }
    if (!record.scopes.includes(scope)) {
      throw new AppError(HttpStatus.FORBIDDEN, ErrorCode.SCOPE_MISSING, `This API key does not have the '${scope}' scope`);
    }
    if (record.allowedOrigins?.length) {
      const origin = requestOrigin(req);
      if (!origin || !record.allowedOrigins.includes(origin)) {
        throw new AppError(HttpStatus.FORBIDDEN, ErrorCode.ORIGIN_NOT_ALLOWED, 'This API key may not be used from this origin');
      }
    }

    req.apiKey = record;
    req.apiKeyId = record.id;
    const usage = await this.keys.countRequest(record.id);
    if (usage) {
      const remaining = Math.max(0, record.rateLimitPerMinute - usage.count);
      res.setHeader('X-RateLimit-Limit', String(record.rateLimitPerMinute));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(usage.resetSeconds));
      if (usage.count > record.rateLimitPerMinute) {
        throw new AppError(
          HttpStatus.TOO_MANY_REQUESTS,
          ErrorCode.RATE_LIMITED,
          `Rate limit of ${record.rateLimitPerMinute} requests per minute exceeded`,
          undefined,
          { 'Retry-After': String(usage.resetSeconds) }
        );
      }
    }
    void this.keys.touch(record.id);
    return true;
  }
}
