import type { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { SessionCookies } from './session-cookies.js';

function cookies(secure: boolean) {
  const config = { get: () => secure } as unknown as ConfigService;
  return new SessionCookies(config as never);
}

function response() {
  return { cookie: vi.fn(), clearCookie: vi.fn() };
}

describe('SessionCookies', () => {
  it('uses the __Host- prefix with Secure cookies', () => {
    expect(cookies(true).sessionCookieName).toBe('__Host-nova_session');
    expect(cookies(false).sessionCookieName).toBe('nova_session');
  });

  it('sets the session cookie HttpOnly, SameSite=Lax, Path=/, with an expiry', () => {
    const res = response();
    const expires = new Date('2030-01-01T00:00:00Z');

    cookies(true).setSession(res as unknown as Response, 'token', expires);

    expect(res.cookie).toHaveBeenCalledWith('__Host-nova_session', 'token', {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      expires,
    });
  });

  it('sets the XSRF cookie readable by scripts but SameSite=Strict', () => {
    const res = response();

    cookies(false).setXsrf(res as unknown as Response, 'csrf');

    expect(res.cookie).toHaveBeenCalledWith('XSRF-TOKEN', 'csrf', {
      path: '/',
      secure: false,
      httpOnly: false,
      sameSite: 'strict',
    });
  });

  it('ignores missing, empty or oversized cookie values', () => {
    const c = cookies(false);
    const req = (value: unknown) => ({ cookies: { nova_session: value } }) as never;
    expect(c.readSession(req(undefined))).toBeUndefined();
    expect(c.readSession(req(''))).toBeUndefined();
    expect(c.readSession(req('x'.repeat(300)))).toBeUndefined();
    expect(c.readSession(req(['array']))).toBeUndefined();
    expect(c.readSession(req('ok'))).toBe('ok');
  });
});
