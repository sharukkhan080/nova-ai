import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { STATUS_CODES } from 'node:http';
import type { ApiError, ValidationIssue } from '@nova/shared';

/**
 * Converts every error into the shared `ApiError` shape. Unexpected errors are
 * logged server-side and reported to the client as a generic 500, so stack
 * traces, SQL and other internals never reach the browser.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toApiError(exception);
    res.status(body.statusCode).json(body);
  }

  private toApiError(exception: unknown): ApiError {
    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const response = exception.getResponse();
      let message = exception.message;
      let issues: ValidationIssue[] | undefined;
      if (typeof response === 'object' && response !== null) {
        const r = response as { message?: unknown; issues?: ValidationIssue[] };
        if (typeof r.message === 'string') message = r.message;
        if (Array.isArray(r.message)) message = r.message.join('; ');
        issues = r.issues;
      }
      if (statusCode >= 500) {
        this.logger.error(exception.message, exception.stack);
      }
      return { statusCode, error: STATUS_CODES[statusCode] ?? 'Error', message, issues };
    }

    this.logger.error(
      exception instanceof Error ? exception.message : 'Unknown error',
      exception instanceof Error ? exception.stack : undefined,
    );
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: STATUS_CODES[500] ?? 'Internal Server Error',
      message: 'An unexpected error occurred',
    };
  }
}
