import {
  apiErrorSchema,
  sessionListSchema,
  sessionStateSchema,
  XSRF_COOKIE_NAME,
} from '@nova/shared';
import request from 'supertest';
import { hashToken } from '../src/auth/tokens.js';
import { ROTATION_GRACE_MS } from '../src/auth/session.service.js';
import {
  APP_ORIGIN,
  BrowserClient,
  createTestApp,
  registerUser,
  SESSION_COOKIE,
  setCookies,
  type TestApp,
  withSessionToken,
} from './support/test-app.js';

const PASSWORD = 'correct horse battery staple';

describe('Authentication (integration, real PostgreSQL)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    await t.reset();
  });

  afterAll(async () => {
    await t.close();
  });

  const sessionRow = (token: string) =>
    t.prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });

  describe('registration', () => {
    it('creates the user, stores an Argon2id hash and signs the user in', async () => {
      const client = new BrowserClient(t.app);
      await client.open();

      const res = await client.post('/api/auth/register', {
        email: '  Ada@Example.COM ',
        password: PASSWORD,
        displayName: ' Ada ',
      });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({
        user: {
          id: expect.any(String),
          email: 'ada@example.com',
          displayName: 'Ada',
          timezone: 'UTC',
          createdAt: expect.any(String),
        },
      });
      expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);

      const stored = await t.prisma.user.findUniqueOrThrow({ where: { email: 'ada@example.com' } });
      expect(stored.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,p=1,t=2\$/);
      expect(stored.passwordHash).not.toContain(PASSWORD);

      const cookies = setCookies(res);
      const session = cookies.get(SESSION_COOKIE);
      expect(session?.attrs).toMatch(/HttpOnly/i);
      expect(session?.attrs).toMatch(/SameSite=Lax/i);
      expect(session?.attrs).toMatch(/Path=\//i);
      expect(session?.attrs).toMatch(/Expires=/i);
      expect(cookies.get(XSRF_COOKIE_NAME)?.attrs).toMatch(/SameSite=Strict/i);
      expect(cookies.get(XSRF_COOKIE_NAME)?.attrs).not.toMatch(/HttpOnly/i);

      // Only the token hash is persisted.
      const row = await sessionRow(client.sessionToken!);
      expect(row.userId).toBe(stored.id);
      expect(row.tokenHash).not.toBe(client.sessionToken);
    });

    it('rejects a duplicate email regardless of case with 409', async () => {
      await registerUser(t.app, { email: 'dup@example.com' });

      const client = new BrowserClient(t.app);
      await client.open();
      const res = await client.post('/api/auth/register', {
        email: 'DUP@example.com',
        password: PASSWORD,
        displayName: 'Again',
      });

      expect(res.status).toBe(409);
      expect(apiErrorSchema.parse(res.body).message).toBe(
        'An account with this email already exists',
      );
    });

    it('returns field-level validation errors without echoing submitted values', async () => {
      const client = new BrowserClient(t.app);
      await client.open();

      const res = await client.post('/api/auth/register', {
        email: 'not-an-email',
        password: 'tooShort1',
        displayName: '',
      });

      expect(res.status).toBe(400);
      const body = apiErrorSchema.parse(res.body);
      expect(body.issues?.map((i) => i.path).sort()).toEqual(['displayName', 'email', 'password']);
      expect(res.text).not.toContain('tooShort1');
      expect(res.text).not.toContain('not-an-email');
    });

    it('rejects a client-supplied userId or other unknown fields', async () => {
      const client = new BrowserClient(t.app);
      await client.open();

      const res = await client.post('/api/auth/register', {
        email: 'x@example.com',
        password: PASSWORD,
        displayName: 'X',
        userId: '00000000-0000-4000-8000-000000000000',
      });

      expect(res.status).toBe(400);
      expect(await t.prisma.user.count()).toBe(0);
    });

    it('returns a safe 400 for malformed JSON', async () => {
      const client = new BrowserClient(t.app);
      await client.open();

      const res = await client.agent
        .post('/api/auth/register')
        .set('Origin', APP_ORIGIN)
        .set('X-XSRF-TOKEN', client.xsrf!)
        .set('Content-Type', 'application/json')
        .send('{"email": ');

      expect(res.status).toBe(400);
      expect(apiErrorSchema.parse(res.body).message).toBe('Malformed request');
    });
  });

  describe('login and session restoration', () => {
    it('signs in with valid credentials and restores the session on the next visit', async () => {
      const { user } = await registerUser(t.app, {
        email: 'grace@example.com',
        password: PASSWORD,
      });

      const client = new BrowserClient(t.app);
      expect(sessionStateSchema.parse((await client.open()).body)).toEqual({ user: null });

      const login = await client.post('/api/auth/login', {
        email: 'Grace@Example.com',
        password: PASSWORD,
      });
      expect(login.status).toBe(200);
      expect(login.body.user.id).toBe(user.id);

      const restored = await client.get('/api/auth/session');
      expect(restored.status).toBe(200);
      expect(restored.headers['cache-control']).toBe('no-store');
      expect(sessionStateSchema.parse(restored.body).user?.id).toBe(user.id);
    });

    it('answers wrong password and unknown email identically with 401', async () => {
      await registerUser(t.app, { email: 'known@example.com' });
      const client = new BrowserClient(t.app);
      await client.open();

      const wrongPassword = await client.post('/api/auth/login', {
        email: 'known@example.com',
        password: 'definitely not it',
      });
      const unknownEmail = await client.post('/api/auth/login', {
        email: 'nobody@example.com',
        password: 'definitely not it',
      });

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.body).toEqual(unknownEmail.body);
      expect(apiErrorSchema.parse(wrongPassword.body).message).toBe('Invalid email or password');
      expect(setCookies(wrongPassword).has(SESSION_COOKIE)).toBe(false);
    });

    it('issues a new session on login and revokes the one the browser already had', async () => {
      const { client } = await registerUser(t.app, {
        email: 'fix@example.com',
        password: PASSWORD,
      });
      const before = client.sessionToken!;

      const res = await client.post('/api/auth/login', {
        email: 'fix@example.com',
        password: PASSWORD,
      });

      expect(res.status).toBe(200);
      expect(client.sessionToken).toBeDefined();
      expect(client.sessionToken).not.toBe(before);
      expect((await sessionRow(before)).revokedAt).not.toBeNull();
      await withSessionToken(t.app, before).get('/api/me').expect(401);
    });

    it('re-issues an XSRF cookie bound to the session when the browser lost it', async () => {
      const { client } = await registerUser(t.app);
      const token = client.sessionToken!;

      // A fresh agent carrying only the session cookie (XSRF cookie missing).
      const res = await withSessionToken(t.app, token).get('/api/auth/session').expect(200);
      const xsrf = setCookies(res).get(XSRF_COOKIE_NAME)?.value;
      expect(xsrf).toBeDefined();
      expect((await sessionRow(token)).csrfTokenHash).toBe(hashToken(xsrf!));
    });
  });

  describe('logout and revocation', () => {
    it('revokes the session server-side and clears the cookie', async () => {
      const { client } = await registerUser(t.app);
      const token = client.sessionToken!;

      const res = await client.post('/api/auth/logout');

      expect(res.status).toBe(204);
      expect(setCookies(res).get(SESSION_COOKIE)?.value).toBe('');
      expect((await sessionRow(token)).revokedAt).not.toBeNull();
      // Replaying the old token (e.g. a copied cookie) no longer works.
      await withSessionToken(t.app, token).get('/api/me').expect(401);
      expect((await client.get('/api/auth/session')).body).toEqual({ user: null });
    });

    it('lets a user revoke one of their other sessions, which then stops working', async () => {
      const { client: laptop } = await registerUser(t.app, {
        email: 'two@example.com',
        password: PASSWORD,
      });
      const phone = new BrowserClient(t.app);
      await phone.open();
      await phone.post('/api/auth/login', { email: 'two@example.com', password: PASSWORD });

      const { sessions } = sessionListSchema.parse((await laptop.get('/api/sessions')).body);
      expect(sessions).toHaveLength(2);
      const phoneSession = sessions.find((s) => !s.current)!;

      await laptop
        .delete(`/api/sessions/${phoneSession.id}`)
        .then((r) => expect(r.status).toBe(204));

      await phone.get('/api/me').then((r) => expect(r.status).toBe(401));
      await laptop.get('/api/me').then((r) => expect(r.status).toBe(200));
    });
  });

  describe('expiry', () => {
    it('rejects a session past its idle expiry and clears the cookie', async () => {
      const { client } = await registerUser(t.app);
      await t.prisma.session.update({
        where: { tokenHash: hashToken(client.sessionToken!) },
        data: { idleExpiresAt: new Date(Date.now() - 1000) },
      });

      const res = await client.get('/api/me');

      expect(res.status).toBe(401);
      expect(setCookies(res).get(SESSION_COOKIE)?.value).toBe('');
    });

    it('rejects a session past its absolute expiry even if recently active', async () => {
      const { client } = await registerUser(t.app);
      await t.prisma.session.update({
        where: { tokenHash: hashToken(client.sessionToken!) },
        data: { absoluteExpiresAt: new Date(Date.now() - 1000) },
      });

      expect((await client.get('/api/me')).status).toBe(401);
    });

    it('slides the idle expiry forward on activity, capped at the absolute expiry', async () => {
      const { client } = await registerUser(t.app);
      const tokenHash = hashToken(client.sessionToken!);
      const cap = new Date(Date.now() + 5 * 60_000);
      await t.prisma.session.update({
        where: { tokenHash },
        data: {
          lastSeenAt: new Date(Date.now() - 10 * 60_000),
          idleExpiresAt: new Date(Date.now() + 60_000),
          absoluteExpiresAt: cap,
        },
      });

      await client.get('/api/me').then((r) => expect(r.status).toBe(200));

      const row = await t.prisma.session.findUniqueOrThrow({ where: { tokenHash } });
      expect(row.idleExpiresAt.getTime()).toBe(cap.getTime());
      expect(row.lastSeenAt.getTime()).toBeGreaterThan(Date.now() - 10_000);
    });
  });

  describe('token rotation', () => {
    async function ageRotation(token: string, msAgo: number) {
      await t.prisma.session.update({
        where: { tokenHash: hashToken(token) },
        data: { rotatedAt: new Date(Date.now() - msAgo) },
      });
    }

    it('rotates the token after the rotation interval, keeping the same session', async () => {
      const { client } = await registerUser(t.app);
      const original = client.sessionToken!;
      const sessionId = (await sessionRow(original)).id;
      await ageRotation(original, 16 * 60_000);

      const res = await client.get('/api/me');

      expect(res.status).toBe(200);
      const rotated = setCookies(res).get(SESSION_COOKIE)?.value;
      expect(rotated).toBeDefined();
      expect(rotated).not.toBe(original);
      expect((await sessionRow(rotated!)).id).toBe(sessionId);
      // The browser now uses the new token.
      await client.get('/api/me').then((r) => expect(r.status).toBe(200));
    });

    it('accepts the replaced token briefly so in-flight requests do not fail', async () => {
      const { client } = await registerUser(t.app);
      const original = client.sessionToken!;
      await ageRotation(original, 16 * 60_000);
      await client.get('/api/me');

      await withSessionToken(t.app, original).get('/api/me').expect(200);
    });

    it('treats reuse of a replaced token after the grace period as theft and revokes the session', async () => {
      const { client } = await registerUser(t.app);
      const original = client.sessionToken!;
      await ageRotation(original, 16 * 60_000);
      await client.get('/api/me');
      const current = client.sessionToken!;
      await ageRotation(current, ROTATION_GRACE_MS + 5_000);

      await withSessionToken(t.app, original).get('/api/me').expect(401);

      // The whole session is revoked, including for the legitimate holder.
      expect((await sessionRow(current)).revokedAt).not.toBeNull();
      await client.get('/api/me').then((r) => expect(r.status).toBe(401));
    });
  });

  describe('CSRF protection', () => {
    it('rejects state-changing requests without the X-XSRF-TOKEN header', async () => {
      const { client } = await registerUser(t.app);

      const res = await client.agent.post('/api/auth/logout').set('Origin', APP_ORIGIN);

      expect(res.status).toBe(403);
      expect(apiErrorSchema.parse(res.body).message).toBe('Missing or invalid CSRF token');
    });

    it('rejects a token that does not belong to the session', async () => {
      const { client } = await registerUser(t.app);
      const { client: other } = await registerUser(t.app);

      const res = await client.agent
        .post('/api/auth/logout')
        .set('Origin', APP_ORIGIN)
        .set('X-XSRF-TOKEN', other.xsrf!);

      expect(res.status).toBe(403);
    });

    it('rejects requests from a foreign Origin even with a valid token', async () => {
      const { client } = await registerUser(t.app);

      const res = await client.agent
        .post('/api/auth/logout')
        .set('Origin', 'https://evil.example')
        .set('X-XSRF-TOKEN', client.xsrf!);

      expect(res.status).toBe(403);
      expect(apiErrorSchema.parse(res.body).message).toBe('Cross-origin request refused');
    });

    it('rejects cross-site requests identified by Sec-Fetch-Site when Origin is absent', async () => {
      const { client } = await registerUser(t.app);

      const res = await client.agent
        .post('/api/auth/logout')
        .set('Sec-Fetch-Site', 'cross-site')
        .set('X-XSRF-TOKEN', client.xsrf!);

      expect(res.status).toBe(403);
    });

    it('protects anonymous login with the double-submit cookie (login CSRF)', async () => {
      await registerUser(t.app, { email: 'victim@example.com', password: PASSWORD });
      const server = t.app.getHttpServer() as Parameters<typeof request>[0];

      const noToken = await request(server)
        .post('/api/auth/login')
        .set('Origin', APP_ORIGIN)
        .send({ email: 'victim@example.com', password: PASSWORD });
      const mismatched = await request(server)
        .post('/api/auth/login')
        .set('Origin', APP_ORIGIN)
        .set('Cookie', `${XSRF_COOKIE_NAME}=aaa`)
        .set('X-XSRF-TOKEN', 'bbb')
        .send({ email: 'victim@example.com', password: PASSWORD });

      expect(noToken.status).toBe(403);
      expect(mismatched.status).toBe(403);
    });
  });

  describe('server-side enforcement', () => {
    it.each([
      ['get', '/api/me'],
      ['get', '/api/sessions'],
      ['patch', '/api/me'],
      ['delete', '/api/sessions/00000000-0000-4000-8000-000000000000'],
      ['post', '/api/auth/logout'],
    ] as const)('%s %s requires a session (401)', async (method, url) => {
      const client = new BrowserClient(t.app);
      await client.open();

      const res = await client[method](url);

      expect(res.status).toBe(401);
      expect(apiErrorSchema.parse(res.body).message).toBe('Authentication required');
    });

    it('ignores forged or unknown session cookies', async () => {
      await withSessionToken(t.app, 'forged-token-value').get('/api/me').expect(401);
    });
  });
});
