import { Controller, Get, HttpCode, HttpStatus, Post, Query, Res } from '@nestjs/common';
import type { GoogleConnectResponse, GoogleStatus } from '@nova/shared';
import type { Response } from 'express';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { GoogleError, GoogleService } from './google.service.js';

/*
 * The signed-in user's Google connection. Session required and CSRF on writes
 * (global guards); scoped to the session's user. Tokens are never returned.
 */
@Controller('google')
export class GoogleController {
  constructor(private readonly google: GoogleService) {}

  @Get('status')
  status(@CurrentAuth() auth: AuthContext): Promise<GoogleStatus> {
    return this.google.status(auth.userId);
  }

  /** Starts the sign-in: the web app sends the browser to the returned URL. */
  @Post('connect')
  @HttpCode(HttpStatus.OK)
  connect(@CurrentAuth() auth: AuthContext): GoogleConnectResponse {
    return { url: this.google.authUrl(auth.userId) };
  }

  /**
   * Where Google sends the browser back: a top-level GET in the same browser, so the
   * session applies, and the state ties it to the sign-in this user started.
   */
  @Get('callback')
  async callback(
    @CurrentAuth() auth: AuthContext,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    let outcome: 'connected' | 'failed' = 'failed';
    if (code && state) {
      try {
        await this.google.complete(auth.userId, code, state);
        outcome = 'connected';
      } catch (error) {
        if (!(error instanceof GoogleError)) throw error;
      }
    }
    res.redirect(HttpStatus.SEE_OTHER, this.google.settingsUrl(outcome));
  }

  @Post('disconnect')
  @HttpCode(HttpStatus.OK)
  async disconnect(@CurrentAuth() auth: AuthContext): Promise<GoogleStatus> {
    await this.google.disconnect(auth.userId);
    return this.google.status(auth.userId);
  }
}
