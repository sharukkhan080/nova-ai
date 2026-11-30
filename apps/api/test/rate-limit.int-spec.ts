import type { BrowserClient, TestApp } from './support/test-app.js';

// This file gets its own module graph (Vitest isolates test files), so the low
// limits below apply only to the app created here. Configuration is read when
// the app modules are first imported, hence the dynamic import after setting them.
process.env['AUTH_RATE_LIMIT_PER_ACCOUNT'] = '3';
process.env['AUTH_RATE_LIMIT_PER_IP'] = '6';

describe('Authentication rate limiting (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let support: typeof import('./support/test-app.js');

  beforeAll(async () => {
    support = await import('./support/test-app.js');
  });

  beforeEach(async () => {
    // A fresh app per test gives each test fresh in-memory counters.
    t = await support.createTestApp();
    await t.reset();
  });

  afterEach(async () => {
    await t.close();
  });

  async function attemptLogin(client: BrowserClient, email: string) {
    return client.post('/api/auth/login', { email, password: 'wrong password' });
  }

  it('limits login attempts per account and reports Retry-After', async () => {
    const client = new support.BrowserClient(t.app);
    await client.open();

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await attemptLogin(client, 'target@example.com')).status);
    }

    expect(statuses).toEqual([401, 401, 401, 429]);
    const blocked = await attemptLogin(client, 'TARGET@example.com');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(blocked.body.message).toBe('Too many attempts. Please wait and try again.');

    // A different account is still allowed (per-IP budget not yet exhausted).
    expect((await attemptLogin(client, 'other@example.com')).status).toBe(401);
  });

  it('limits attempts per client IP across many accounts', async () => {
    const client = new support.BrowserClient(t.app);
    await client.open();

    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await attemptLogin(client, `user${i}@example.com`)).status);
    }

    expect(statuses.slice(0, 6)).toEqual([401, 401, 401, 401, 401, 401]);
    expect(statuses[6]).toBe(429);
  });

  it('also limits registration attempts', async () => {
    const client = new support.BrowserClient(t.app);
    await client.open();

    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await client.post('/api/auth/register', {
        email: 'spam@example.com',
        password: 'short',
        displayName: 'Spam',
      });
      statuses.push(res.status);
    }

    expect(statuses).toEqual([400, 400, 400, 429]);
  });
});
