import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { CsrfGuard } from './csrf.guard.js';
import { SessionCookies } from './session-cookies.js';
import { hashToken } from './tokens.js';

const ORIGIN = 'http://localhost:4200';

function config(values: Record<string, unknown>) {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

function guard() {
  const cookies = new SessionCookies(config({ SESSION_COOKIE_SECURE: false }) as never);
  return new CsrfGuard(cookies, config({ APP_ORIGIN: ORIGIN }) as never);
}

function context(req: {
  method: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  auth?: Request['auth'];
}): ExecutionContext {
  const headers = Object.fromEntries(
    Object.entries(req.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const request = {
    method: req.method,
    cookies: req.cookies ?? {},
    auth: req.auth,
    get: (name: string) => headers[name.toLowerCase()],
  };
  return { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

describe('CsrfGuard', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('allows safe method %s without a token', (method) => {
    expect(guard().canActivate(context({ method }))).toBe(true);
  });

  it('accepts an anonymous request whose header matches the XSRF cookie', () => {
    const ctx = context({
      method: 'POST',
      headers: { Origin: ORIGIN, 'X-XSRF-TOKEN': 'abc' },
      cookies: { 'XSRF-TOKEN': 'abc' },
    });
    expect(guard().canActivate(ctx)).toBe(true);
  });

  it('accepts an authenticated request whose header matches the session-bound token', () => {
    const ctx = context({
      method: 'DELETE',
      headers: { Origin: ORIGIN, 'X-XSRF-TOKEN': 'session-token' },
      // A stale cookie must not matter: the session binding wins.
      cookies: { 'XSRF-TOKEN': 'something-else' },
      auth: { userId: 'u', sessionId: 's', csrfTokenHash: hashToken('session-token') },
    });
    expect(guard().canActivate(ctx)).toBe(true);
  });

  it.each([
    ['missing header', { Origin: ORIGIN }, { 'XSRF-TOKEN': 'abc' }],
    ['missing cookie', { Origin: ORIGIN, 'X-XSRF-TOKEN': 'abc' }, {}],
    ['mismatch', { Origin: ORIGIN, 'X-XSRF-TOKEN': 'abc' }, { 'XSRF-TOKEN': 'abd' }],
    [
      'foreign origin',
      { Origin: 'https://evil.example', 'X-XSRF-TOKEN': 'abc' },
      { 'XSRF-TOKEN': 'abc' },
    ],
    ['null origin', { Origin: 'null', 'X-XSRF-TOKEN': 'abc' }, { 'XSRF-TOKEN': 'abc' }],
    [
      'cross-site fetch',
      { 'Sec-Fetch-Site': 'cross-site', 'X-XSRF-TOKEN': 'abc' },
      { 'XSRF-TOKEN': 'abc' },
    ],
    [
      'same-site fetch',
      { 'Sec-Fetch-Site': 'same-site', 'X-XSRF-TOKEN': 'abc' },
      { 'XSRF-TOKEN': 'abc' },
    ],
  ])('rejects %s', (_label, headers, cookies) => {
    expect(() => guard().canActivate(context({ method: 'POST', headers, cookies }))).toThrow(
      ForbiddenException,
    );
  });

  it('rejects an authenticated request carrying only the anonymous double-submit pair', () => {
    const ctx = context({
      method: 'POST',
      headers: { Origin: ORIGIN, 'X-XSRF-TOKEN': 'abc' },
      cookies: { 'XSRF-TOKEN': 'abc' },
      auth: { userId: 'u', sessionId: 's', csrfTokenHash: hashToken('session-token') },
    });
    expect(() => guard().canActivate(ctx)).toThrow(ForbiddenException);
  });
});
