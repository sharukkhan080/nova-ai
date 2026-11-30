import { describe, expect, it } from 'vitest';
import { healthResponseSchema, type HealthResponse } from './health.js';

const valid: HealthResponse = {
  status: 'ok',
  service: 'nova-api',
  uptimeSeconds: 12.5,
  timestamp: '2026-10-26T12:00:00.000Z',
  checks: { database: { status: 'up', latencyMs: 3 } },
};

describe('healthResponseSchema', () => {
  it('accepts a well-formed response', () => {
    expect(healthResponseSchema.parse(valid)).toEqual(valid);
  });

  it('accepts a degraded response with unknown latency', () => {
    const degraded = {
      ...valid,
      status: 'degraded',
      checks: { database: { status: 'down', latencyMs: null } },
    };
    expect(healthResponseSchema.safeParse(degraded).success).toBe(true);
  });

  it.each([
    ['unknown status', { ...valid, status: 'fine' }],
    ['wrong service name', { ...valid, service: 'other' }],
    ['non-ISO timestamp', { ...valid, timestamp: 'yesterday' }],
    ['missing database check', { ...valid, checks: {} }],
    ['negative uptime', { ...valid, uptimeSeconds: -1 }],
  ])('rejects %s', (_label, payload) => {
    expect(healthResponseSchema.safeParse(payload).success).toBe(false);
  });
});
