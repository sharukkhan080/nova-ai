import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { healthResponseSchema } from '@nova/shared';
import type { PrismaService } from '../prisma/prisma.service.js';
import { HealthService } from './health.service.js';

function createService(queryRaw: () => Promise<unknown>, timeoutMs = 50) {
  const prisma = { $queryRaw: vi.fn(queryRaw) } as unknown as PrismaService;
  const config = { get: vi.fn(() => timeoutMs) } as unknown as ConfigService;
  return { service: new HealthService(prisma, config as never), prisma };
}

describe('HealthService', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports ok when the database responds', async () => {
    const { service } = createService(() => Promise.resolve([{ '?column?': 1 }]));

    const result = await service.check();

    expect(result.status).toBe('ok');
    expect(result.checks.database.status).toBe('up');
    expect(result.checks.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(healthResponseSchema.safeParse(result).success).toBe(true);
  });

  it('reports degraded without leaking error details when the query fails', async () => {
    const { service } = createService(() =>
      Promise.reject(new Error('password authentication failed for user "nova"')),
    );

    const result = await service.check();

    expect(result.status).toBe('degraded');
    expect(result.checks.database).toEqual({ status: 'down', latencyMs: null });
    expect(JSON.stringify(result)).not.toContain('password');
    expect(healthResponseSchema.safeParse(result).success).toBe(true);
  });

  it('reports degraded when the database does not answer within the timeout', async () => {
    const { service } = createService(() => new Promise(() => undefined), 20);

    const result = await service.check();

    expect(result.status).toBe('degraded');
    expect(result.checks.database.status).toBe('down');
  });
});
