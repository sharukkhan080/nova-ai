import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { IS_PUBLIC_KEY } from './auth.decorators.js';
import { SessionCookies } from './session-cookies.js';
import { SessionService } from './session.service.js';

/**
 * Global guard (registered first). Resolves the session cookie into
 * `req.auth` and rejects every non-public route without a valid session.
 */
@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly cookies: SessionCookies,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const token = this.cookies.readSession(req);
    if (token) {
      const resolved = await this.sessions.resolve(token);
      if (resolved) {
        req.auth = resolved.auth;
        if (resolved.rotatedToken) {
          this.cookies.setSession(res, resolved.rotatedToken, resolved.absoluteExpiresAt);
        }
      } else {
        this.cookies.clearSession(res);
      }
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!req.auth && !isPublic) {
      throw new UnauthorizedException('Authentication required');
    }
    return true;
  }
}
