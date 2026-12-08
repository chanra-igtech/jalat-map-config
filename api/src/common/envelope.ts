import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  SetMetadata
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { Observable, map } from 'rxjs';

export interface ResponseMeta {
  requestId?: string;
  /** Dataset version (OSM snapshot) the answer was computed on. */
  datasetVersion?: string;
  /** true when the answer came from the Redis cache. */
  cached?: boolean;
  warnings?: string[];
  [key: string]: unknown;
}

/** A handler result with response metadata. Plain return values become `data` with no extra meta. */
export class ApiResult<T> {
  constructor(
    readonly data: T,
    readonly meta: ResponseMeta = {}
  ) {}
}

export interface Envelope<T> {
  statusCode: number;
  message: string;
  data: T;
  meta: ResponseMeta;
}

const RAW = 'jalat:raw-response';
/** Opt out of the envelope (health checks, Prometheus metrics). */
export const RawResponse = () => SetMetadata(RAW, true);

/** Wraps successful responses as {statusCode, message, data, meta}. */
@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (this.reflector.getAllAndOverride<boolean>(RAW, [context.getHandler(), context.getClass()])) {
      return next.handle();
    }
    const req = context.switchToHttp().getRequest<Request & { id?: string }>();
    const res = context.switchToHttp().getResponse<Response>();
    return next.handle().pipe(
      map((value): Envelope<unknown> => {
        const result = value instanceof ApiResult ? value : new ApiResult(value);
        return {
          statusCode: res.statusCode,
          message: 'OK',
          data: result.data,
          meta: { requestId: req.id, ...result.meta }
        };
      })
    );
  }
}
