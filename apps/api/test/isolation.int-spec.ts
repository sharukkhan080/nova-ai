import type { SessionSummary } from '@nova/shared';
import { hashToken } from '../src/auth/tokens.js';
import {
  type BrowserClient,
  createTestApp,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/**
 * Cross-user data isolation: identity comes only from the session, and every
 * user-owned row is filtered by that identity.
 */
describe('Cross-user data isolation (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let alice: { client: BrowserClient; user: { id: string; email: string; displayName: string } };
  let bob: { client: BrowserClient; user: { id: string; email: string; displayName: string } };

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    await t.reset();
    alice = await registerUser(t.app, { email: 'alice@example.com', displayName: 'Alice' });
    bob = await registerUser(t.app, { email: 'bob@example.com', displayName: 'Bob' });
  });

  afterAll(async () => {
    await t.close();
  });

  it('GET /api/me returns only the caller’s own profile', async () => {
    expect((await alice.client.get('/api/me')).body.user.id).toBe(alice.user.id);
    expect((await bob.client.get('/api/me')).body.user.id).toBe(bob.user.id);
  });

  it('ignores user identifiers supplied in the query string', async () => {
    const res = await bob.client.get(`/api/me?userId=${alice.user.id}`);
    expect(res.body.user.id).toBe(bob.user.id);
  });

  it('rejects a userId in the request body instead of acting on another user', async () => {
    const res = await bob.client.patch('/api/me', { displayName: 'Hacked', userId: alice.user.id });

    expect(res.status).toBe(400);
    const aliceRow = await t.prisma.user.findUniqueOrThrow({ where: { id: alice.user.id } });
    expect(aliceRow.displayName).toBe('Alice');
  });

  it('updates only the caller’s own profile', async () => {
    const res = await bob.client.patch('/api/me', { displayName: 'Robert' });

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: bob.user.id, displayName: 'Robert' });
    const aliceRow = await t.prisma.user.findUniqueOrThrow({ where: { id: alice.user.id } });
    expect(aliceRow.displayName).toBe('Alice');
  });

  it('lists only the caller’s own sessions', async () => {
    const aliceSessions = (await alice.client.get('/api/sessions')).body
      .sessions as SessionSummary[];
    const bobSessions = (await bob.client.get('/api/sessions')).body.sessions as SessionSummary[];

    const aliceDb = await t.prisma.session.findMany({ where: { userId: alice.user.id } });
    const bobDb = await t.prisma.session.findMany({ where: { userId: bob.user.id } });
    expect(aliceSessions.map((s) => s.id)).toEqual(aliceDb.map((s) => s.id));
    expect(bobSessions.map((s) => s.id)).toEqual(bobDb.map((s) => s.id));
    expect(aliceSessions.some((s) => bobDb.some((b) => b.id === s.id))).toBe(false);
  });

  it('cannot revoke another user’s session: 404, and the session keeps working', async () => {
    const aliceSession = await t.prisma.session.findUniqueOrThrow({
      where: { tokenHash: hashToken(alice.client.sessionToken!) },
    });

    const res = await bob.client.delete(`/api/sessions/${aliceSession.id}`);

    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Session not found');
    const row = await t.prisma.session.findUniqueOrThrow({ where: { id: aliceSession.id } });
    expect(row.revokedAt).toBeNull();
    expect((await alice.client.get('/api/me')).status).toBe(200);
  });

  it('returns the same 404 for a non-existent session id (no existence oracle)', async () => {
    const res = await bob.client.delete('/api/sessions/7d8c2f4e-1b3a-4c5d-9e6f-0a1b2c3d4e5f');
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Session not found');
  });

  it('rejects a malformed session id with 400', async () => {
    const res = await bob.client.delete('/api/sessions/not-a-uuid');
    expect(res.status).toBe(400);
  });
});
