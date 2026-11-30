import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import type { HealthResponse } from '@nova/shared';
import { HealthController } from './health.controller.js';
import type { HealthService } from './health.service.js';

function response() {
  const res = { status: vi.fn(), setHeader: vi.fn() };
  res.status.mockReturnValue(res);
  return res;
}

function body(status: HealthResponse['status']): HealthResponse {
  return {
    status,
    service: 'nova-api',
    uptimeSeconds: 1,
    timestamp: new Date().toISOString(),
    checks: {
      database:
        status === 'ok' ? { status: 'up', latencyMs: 1 } : { status: 'down', latencyMs: null },
    },
  };
}

describe('HealthController', () => {
  it.each([
    ['ok', HttpStatus.OK],
    ['degraded', HttpStatus.SERVICE_UNAVAILABLE],
  ] as const)('responds to %s with HTTP %i and no-store caching', async (status, code) => {
    const health = { check: vi.fn().mockResolvedValue(body(status)) } as unknown as HealthService;
    const res = response();

    const result = await new HealthController(health).get(res as unknown as Response);

    expect(result.status).toBe(status);
    expect(res.status).toHaveBeenCalledWith(code);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });
});
