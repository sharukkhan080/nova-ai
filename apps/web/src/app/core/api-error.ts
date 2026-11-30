import { HttpErrorResponse } from '@angular/common/http';
import { type ApiError, apiErrorSchema } from '@nova/shared';

/** Extracts the API's error body, or null for network/proxy failures and unexpected shapes. */
export function readApiError(error: unknown): ApiError | null {
  if (!(error instanceof HttpErrorResponse)) {
    return null;
  }
  const parsed = apiErrorSchema.safeParse(error.error);
  return parsed.success ? parsed.data : null;
}

/** A user-facing message for a failed request. */
export function describeError(
  error: unknown,
  fallback = 'Something went wrong. Please try again.',
) {
  const api = readApiError(error);
  if (api) {
    // The API answered with a structured error (including its own 503s, e.g.
    // "Ollama is not running"); show its message.
    return api.statusCode === 403 && api.message.includes('CSRF')
      ? 'Your security token expired. Please reload the page and try again.'
      : api.message;
  }
  if (error instanceof HttpErrorResponse && (error.status === 0 || error.status >= 502)) {
    // Network failure, or the dev proxy reporting that the API process is down.
    return 'Cannot reach the EVA API. Check that it is running and try again.';
  }
  return fallback;
}
