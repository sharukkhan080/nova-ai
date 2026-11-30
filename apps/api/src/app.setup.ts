import type { INestApplication, NestApplicationOptions } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { STATUS_CODES } from 'node:http';
import type { ApiError } from '@nova/shared';
import { ApiExceptionFilter } from './common/api-exception.filter.js';

export const API_PREFIX = 'api';
export const JSON_BODY_LIMIT = '32kb';

/**
 * Options for `NestFactory.create` / `createNestApplication`. Nest's built-in
 * body parser is disabled because it reports raw parser messages to clients;
 * `configureApp` installs its own with a generic error response.
 */
export const APP_OPTIONS: NestApplicationOptions = { bodyParser: false };

/**
 * HTTP-level configuration shared by `main.ts` and the integration tests, so
 * tests exercise the same prefix, middleware and error handling as the server.
 *
 * CORS is intentionally not enabled: in development the Angular dev server
 * proxies `/api` to this process, keeping browser requests same-origin.
 */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix(API_PREFIX);
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(bodyParserErrorHandler);
  app.use(cookieParser());
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  return app;
}

/** Turns malformed or oversized bodies into a generic `ApiError` without parser details. */
function bodyParserErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction) {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== 'number' || status < 400 || status >= 500) {
    next(err);
    return;
  }
  const body: ApiError = {
    statusCode: status,
    error: STATUS_CODES[status] ?? 'Error',
    message: status === 413 ? 'Request body too large' : 'Malformed request',
  };
  res.status(status).json(body);
}
