import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { healthResponseSchema } from '@nova/shared';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../src/app.setup.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp, type TestApp } from './support/test-app.js';

describe('GET /api/health (integration)', () => {
  describe('with the real test database', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createTestApp();
    });

    afterAll(async () => {
      await t.close();
    });

    it('is connected to the dedicated test database, not the development one', async () => {
      const rows = await t.prisma.$queryRawUnsafe<{ db: string }[]>(
        'SELECT current_database() AS db',
      );
      expect(rows[0]?.db).toMatch(/_test$/);
    });

    it('returns 200 with a valid body and the database up, without authentication', async () => {
      const res = await request(t.app.getHttpServer()).get('/api/health').expect(200);

      const body = healthResponseSchema.parse(res.body);
      expect(body.status).toBe('ok');
      expect(body.checks.database.status).toBe('up');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('sends security headers', async () => {
      const res = await request(t.app.getHttpServer()).get('/api/health');

      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('serves routes only under the /api prefix', async () => {
      // Unprefixed paths do not match any route; the global auth guard is never reached.
      await request(t.app.getHttpServer()).get('/health').expect(404);
    });
  });

  describe('with the database unavailable', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(PrismaService)
        .useValue({
          $queryRaw: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5432')),
          $disconnect: () => Promise.resolve(),
        })
        .compile();
      app = configureApp(moduleRef.createNestApplication({ ...APP_OPTIONS, logger: false }));
      await app.init();
    });

    afterAll(async () => {
      await app.close();
    });

    it('returns 503 with a degraded body and no internal error details', async () => {
      const res = await request(app.getHttpServer()).get('/api/health').expect(503);

      const body = healthResponseSchema.parse(res.body);
      expect(body.status).toBe('degraded');
      expect(body.checks.database).toEqual({ status: 'down', latencyMs: null });
      expect(res.text).not.toContain('ECONNREFUSED');
    });
  });
});
