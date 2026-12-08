import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  ValidationError
} from '@nestjs/common';
import { Request, Response } from 'express';

/** Stable machine-readable codes. Clients branch on `errorCode`, never on `message`. */
export const ErrorCode = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_API_KEY: 'INVALID_API_KEY',
  FORBIDDEN: 'FORBIDDEN',
  SCOPE_MISSING: 'SCOPE_MISSING',
  ORIGIN_NOT_ALLOWED: 'ORIGIN_NOT_ALLOWED',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  OUT_OF_COVERAGE: 'OUT_OF_COVERAGE',
  NO_ROUTE: 'NO_ROUTE',
  LOCATION_NOT_ROUTABLE: 'LOCATION_NOT_ROUTABLE',
  UNREACHABLE_LOCATION: 'UNREACHABLE_LOCATION',
  TOO_MANY_LOCATIONS: 'TOO_MANY_LOCATIONS',
  RATE_LIMITED: 'RATE_LIMITED',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  UPSTREAM_TIMEOUT: 'UPSTREAM_TIMEOUT',
  DATASET_UNAVAILABLE: 'DATASET_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
} as const;
export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  400: ErrorCode.BAD_REQUEST,
  401: ErrorCode.UNAUTHORIZED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  422: ErrorCode.VALIDATION_FAILED,
  429: ErrorCode.RATE_LIMITED,
  502: ErrorCode.UPSTREAM_ERROR,
  503: ErrorCode.UPSTREAM_UNAVAILABLE,
  504: ErrorCode.UPSTREAM_TIMEOUT
};

export class AppError extends HttpException {
  constructor(
    status: number,
    readonly errorCode: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>
  ) {
    super({ statusCode: status, message, errorCode, details }, status);
  }
}

/** class-validator errors → 422 with one entry per field (nested paths joined with '.'). */
export function validationError(errors: ValidationError[]): AppError {
  const details: { field: string; errors: string[] }[] = [];
  const walk = (list: ValidationError[], prefix: string) => {
    for (const e of list) {
      const field = prefix ? `${prefix}.${e.property}` : e.property;
      if (e.constraints) details.push({ field, errors: Object.values(e.constraints) });
      if (e.children?.length) walk(e.children, field);
    }
  };
  walk(errors, '');
  const first = details[0];
  return new AppError(
    HttpStatus.UNPROCESSABLE_ENTITY,
    ErrorCode.VALIDATION_FAILED,
    first ? `${first.field}: ${first.errors[0]}` : 'Validation failed',
    details
  );
}

/** Every error leaves as {statusCode, message, errorCode, details?, requestId}. */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Exception');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { id?: string }>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: Record<string, unknown> = {
      statusCode: status,
      message: 'Internal server error',
      errorCode: ErrorCode.INTERNAL_ERROR
    };

    // Health checks keep Terminus' own body ({status, info, error, details}).
    if (exception instanceof HttpException && req.path.startsWith('/health')) {
      res.status(exception.getStatus()).json(exception.getResponse());
      return;
    }
    if (exception instanceof AppError) {
      status = exception.getStatus();
      body = exception.getResponse() as Record<string, unknown>;
      if (exception.headers) for (const [k, v] of Object.entries(exception.headers)) res.setHeader(k, v);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      const message =
        typeof r === 'string'
          ? r
          : Array.isArray((r as { message?: unknown }).message)
            ? ((r as { message: string[] }).message[0] ?? exception.message)
            : String((r as { message?: unknown }).message ?? exception.message);
      body = { statusCode: status, message, errorCode: CODE_BY_STATUS[status] ?? `HTTP_${status}` };
    }

    if (status >= 500) {
      this.log.error(
        { requestId: req.id, path: req.path, errorCode: body.errorCode, message: body.message },
        exception instanceof Error ? exception.stack : undefined
      );
    }
    if (body.details === undefined) delete body.details;
    res.status(status).json({ ...body, statusCode: status, requestId: req.id });
  }
}
