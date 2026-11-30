import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { XSRF_COOKIE_NAME } from '@nova/shared';
import type { CookieOptions, Request, Response } from 'express';
import type { Env } from '../config/env.schema.js';

/**
 * Cookie policy.
 *
 * - Session cookie: HttpOnly (unreadable by JavaScript), SameSite=Lax, Path=/,
 *   expires with the session's absolute lifetime. When Secure is enabled the
 *   `__Host-` prefix is used, which browsers only accept with Secure, Path=/ and
 *   no Domain — so the cookie cannot be set or shadowed by a subdomain.
 * - XSRF cookie: readable by JavaScript (Angular copies it into the
 *   X-XSRF-TOKEN header), SameSite=Strict, browser-session lifetime.
 */
@Injectable()
export class SessionCookies {
  readonly secure: boolean;
  readonly sessionCookieName: string;

  constructor(config: ConfigService<Env, true>) {
    this.secure = config.get('SESSION_COOKIE_SECURE', { infer: true });
    this.sessionCookieName = this.secure ? '__Host-nova_session' : 'nova_session';
  }

  readSession(req: Request): string | undefined {
    return readCookie(req, this.sessionCookieName);
  }

  readXsrf(req: Request): string | undefined {
    return readCookie(req, XSRF_COOKIE_NAME);
  }

  setSession(res: Response, token: string, expires: Date): void {
    res.cookie(this.sessionCookieName, token, {
      ...this.base(),
      httpOnly: true,
      sameSite: 'lax',
      expires,
    });
  }

  clearSession(res: Response): void {
    res.clearCookie(this.sessionCookieName, { ...this.base(), httpOnly: true, sameSite: 'lax' });
  }

  setXsrf(res: Response, token: string): void {
    res.cookie(XSRF_COOKIE_NAME, token, { ...this.base(), httpOnly: false, sameSite: 'strict' });
  }

  private base(): CookieOptions {
    return { path: '/', secure: this.secure };
  }
}

function readCookie(req: Request, name: string): string | undefined {
  const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : undefined;
}
