import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { XSRF_HEADER_NAME } from '@nova/shared';
import type { Request } from 'express';
import type { Env } from '../config/env.schema.js';
import { SessionCookies } from './session-cookies.js';
import { hashToken, safeEqual } from './tokens.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard (registered after authentication) protecting every state-changing
 * request, including login and registration:
 *
 * 1. Origin check — the Origin header (or Sec-Fetch-Site when Origin is absent)
 *    must identify the EVA web app.
 * 2. Token check — the X-XSRF-TOKEN header must match
 *    - the CSRF token bound to the session (authenticated requests), or
 *    - the XSRF cookie (anonymous requests: double-submit).
 *
 * Cross-site pages can neither read the XSRF cookie nor send custom headers
 * (CORS is disabled), so they cannot produce a matching header.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly appOrigin: string;

  constructor(
    private readonly cookies: SessionCookies,
    config: ConfigService<Env, true>,
  ) {
    this.appOrigin = new URL(config.get('APP_ORIGIN', { infer: true })).origin;
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(req.method)) {
      return true;
    }

    const origin = req.get('origin');
    if (origin !== undefined) {
      if (origin !== this.appOrigin) {
        throw new ForbiddenException('Cross-origin request refused');
      }
    } else {
      const fetchSite = req.get('sec-fetch-site');
      if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        throw new ForbiddenException('Cross-site request refused');
      }
    }

    const header = req.get(XSRF_HEADER_NAME);
    if (!header || header.length > 256) {
      throw new ForbiddenException('Missing or invalid CSRF token');
    }

    const valid = req.auth
      ? safeEqual(hashToken(header), req.auth.csrfTokenHash)
      : (() => {
          const cookie = this.cookies.readXsrf(req);
          return cookie !== undefined && safeEqual(header, cookie);
        })();
    if (!valid) {
      throw new ForbiddenException('Missing or invalid CSRF token');
    }
    return true;
  }
}
