import { HttpErrorResponse } from '@angular/common/http';
import { healthResponseSchema, type HealthResponse } from '@nova/shared';

/** Everything the health panel can display, derived from the request state. */
export type HealthView =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'degraded'; data: HealthResponse }
  | { kind: 'unreachable' }
  | { kind: 'invalid' };

export function toHealthView(
  value: HealthResponse | undefined,
  error: unknown,
  loading: boolean,
): HealthView {
  if (error) {
    return fromError(error);
  }
  if (value) {
    return { kind: value.status === 'ok' ? 'ok' : 'degraded', data: value };
  }
  return loading ? { kind: 'loading' } : { kind: 'unreachable' };
}

function fromError(error: unknown): HealthView {
  if (error instanceof HttpErrorResponse) {
    // A degraded API still answers with a well-formed body (HTTP 503).
    const parsed = healthResponseSchema.safeParse(error.error);
    if (parsed.success) {
      return { kind: 'degraded', data: parsed.data };
    }
    // Network failure (status 0) or the dev proxy reporting the API is down (5xx).
    return { kind: 'unreachable' };
  }
  // The response arrived but did not match the shared contract.
  return { kind: 'invalid' };
}
