import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  type AuthUser,
  type LoginRequest,
  loginRequestSchema,
  type RegisterRequest,
  registerRequestSchema,
  type SessionState,
} from '@nova/shared';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { UsersService } from '../users/users.service.js';
import { AuthThrottlerGuard } from './auth-throttler.guard.js';
import { CurrentAuth, Public } from './auth.decorators.js';
import { AuthService } from './auth.service.js';
import type { AuthContext } from './auth.types.js';
import { SessionCookies } from './session-cookies.js';
import { SessionService } from './session.service.js';
import { generateToken, hashToken, safeEqual } from './tokens.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly users: UsersService,
    private readonly cookies: SessionCookies,
  ) {}

  /**
   * Session restoration. Always 200: `{ user }` when the session cookie is valid,
   * `{ user: null }` otherwise. Also makes sure the browser holds an XSRF cookie
   * that matches the session (or a fresh anonymous one).
   */
  @Public()
  @Get('session')
  async session(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionState> {
    res.setHeader('Cache-Control', 'no-store');
    const xsrf = this.cookies.readXsrf(req);

    if (!req.auth) {
      if (!xsrf) {
        this.cookies.setXsrf(res, generateToken());
      }
      return { user: null };
    }

    if (!xsrf || !safeEqual(hashToken(xsrf), req.auth.csrfTokenHash)) {
      this.cookies.setXsrf(res, await this.sessions.regenerateCsrfToken(req.auth.sessionId));
    }
    return { user: await this.users.getProfile(req.auth.userId) };
  }

  @Public()
  @UseGuards(AuthThrottlerGuard)
  @Post('register')
  async register(
    @Body(new ZodValidationPipe(registerRequestSchema)) body: RegisterRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUser }> {
    const user = await this.auth.register(body);
    await this.startSession(user.id, req, res);
    return { user };
  }

  @Public()
  @UseGuards(AuthThrottlerGuard)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new ZodValidationPipe(loginRequestSchema)) body: LoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthUser }> {
    const user = await this.auth.verifyCredentials(body);
    await this.startSession(user.id, req, res);
    return { user };
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.sessions.revokeForUser(auth.userId, auth.sessionId);
    this.cookies.clearSession(res);
    this.cookies.setXsrf(res, generateToken());
  }

  /**
   * Issues a brand-new session (new token and CSRF token). Any session the
   * request arrived with is revoked, so a pre-planted cookie can never become
   * an authenticated one (session fixation).
   */
  private async startSession(userId: string, req: Request, res: Response): Promise<void> {
    if (req.auth) {
      await this.sessions.revokeForUser(req.auth.userId, req.auth.sessionId);
    }
    const issued = await this.sessions.create(userId, {
      userAgent: req.get('user-agent'),
      ipAddress: req.ip,
    });
    this.cookies.setSession(res, issued.token, issued.absoluteExpiresAt);
    this.cookies.setXsrf(res, issued.csrfToken);
  }
}
