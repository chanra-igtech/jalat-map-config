import { INestApplication, applyDecorators } from '@nestjs/common';
import { ApiResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import basicAuth from 'express-basic-auth';

import { CommonEnv } from './config';
import { ErrorCode } from './errors';

export function envelopeExample(data: unknown, meta: Record<string, unknown> = {}) {
  return {
    statusCode: 200,
    message: 'OK',
    data,
    meta: { requestId: '5d1c2c55-3f7e-4f7e-9d5a-0f0b9a3d2e11', datasetVersion: '2026-12-07-5', cached: false, ...meta }
  };
}

const ERRORS: Record<number, { description: string; errorCode: string; message: string; details?: unknown }> = {
  401: { description: 'Missing, invalid, revoked or expired API key', errorCode: ErrorCode.INVALID_API_KEY, message: 'Invalid, revoked or expired API key' },
  403: { description: 'The key lacks the scope, or is not allowed from this origin', errorCode: ErrorCode.SCOPE_MISSING, message: "This API key does not have the 'routing' scope" },
  404: { description: 'Not found', errorCode: ErrorCode.NOT_FOUND, message: 'Not found' },
  422: {
    description: 'Invalid input (VALIDATION_FAILED), outside the map (OUT_OF_COVERAGE) or no route (NO_ROUTE, LOCATION_NOT_ROUTABLE, UNREACHABLE_LOCATION)',
    errorCode: ErrorCode.VALIDATION_FAILED,
    message: 'lat: lat must be a latitude string or number',
    details: [{ field: 'lat', errors: ['lat must be a latitude string or number'] }]
  },
  429: { description: "The key's requests-per-minute limit is exceeded (see Retry-After)", errorCode: ErrorCode.RATE_LIMITED, message: 'Rate limit of 600 requests per minute exceeded' },
  502: { description: 'A map engine failed', errorCode: ErrorCode.UPSTREAM_ERROR, message: 'The valhalla engine failed (HTTP 500)' },
  503: { description: 'A map engine is unavailable (circuit open) or no dataset is active', errorCode: ErrorCode.UPSTREAM_UNAVAILABLE, message: 'The valhalla engine is unavailable; retry shortly' },
  504: { description: 'A map engine did not answer in time', errorCode: ErrorCode.UPSTREAM_TIMEOUT, message: 'The valhalla engine did not answer in time' }
};

/** Documents the standard error envelope for the given statuses. */
export const ApiErrors = (...statuses: number[]) =>
  applyDecorators(
    ...statuses.map(status => {
      const e = ERRORS[status];
      return ApiResponse({
        status,
        description: e.description,
        schema: {
          example: {
            statusCode: status,
            message: e.message,
            errorCode: e.errorCode,
            ...(e.details ? { details: e.details } : {}),
            requestId: '5d1c2c55-3f7e-4f7e-9d5a-0f0b9a3d2e11'
          }
        }
      });
    })
  );

/** Swagger UI at `${path}` and the JSON at `${path}-json`; basic auth when credentials are configured. */
export function setupSwagger(app: INestApplication, config: CommonEnv, opts: { title: string; description: string; path: string; apiKey: boolean }) {
  if (!config.SWAGGER_ENABLED) return;
  if (config.SWAGGER_USER && config.SWAGGER_PASSWORD) {
    app.use(
      [`/${opts.path}`, `/${opts.path}-json`],
      basicAuth({ users: { [config.SWAGGER_USER]: config.SWAGGER_PASSWORD }, challenge: true, realm: 'Jalat Map API docs' })
    );
  }
  const builder = new DocumentBuilder().setTitle(opts.title).setDescription(opts.description).setVersion('1.0');
  if (opts.apiKey) builder.addApiKey({ type: 'apiKey', in: 'header', name: 'x-api-key' }, 'api-key');
  else builder.addBearerAuth();
  const document = SwaggerModule.createDocument(app, builder.build());
  SwaggerModule.setup(opts.path, app, document, {
    jsonDocumentUrl: `${opts.path}-json`,
    swaggerOptions: { persistAuthorization: true, displayRequestDuration: true }
  });
}
