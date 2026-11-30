// Shared schemas use `zod/mini`: the tree-shakable build keeps the browser bundle
// small. Validation behaviour is the same as the full `zod` API.
import * as z from 'zod/mini';

/** Status of one dependency the API relies on. */
export const dependencyCheckSchema = z.object({
  status: z.enum(['up', 'down']),
  latencyMs: z.nullable(z.number().check(z.nonnegative())),
});

/**
 * Response body of `GET /api/health`.
 *
 * `ok` means every dependency is up; `degraded` means the API process is running
 * but at least one dependency (e.g. the database) is unavailable. A degraded
 * response is served with HTTP 503 so load balancers treat it as unhealthy.
 */
export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  service: z.literal('nova-api'),
  uptimeSeconds: z.number().check(z.nonnegative()),
  timestamp: z.iso.datetime(),
  checks: z.object({
    database: dependencyCheckSchema,
  }),
});

export type DependencyCheck = z.infer<typeof dependencyCheckSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
