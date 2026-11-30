import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Res,
} from '@nestjs/common';
import type { SessionList } from '@nova/shared';
import type { Response } from 'express';
import { CurrentAuth } from './auth.decorators.js';
import type { AuthContext } from './auth.types.js';
import { SessionCookies } from './session-cookies.js';
import { SessionService } from './session.service.js';

/** The caller's own sessions (devices). Every query is scoped to the session's user. */
@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessions: SessionService,
    private readonly cookies: SessionCookies,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext): Promise<SessionList> {
    return { sessions: await this.sessions.listActiveForUser(auth.userId, auth.sessionId) };
  }

  /** 404 for sessions that are not the caller's — indistinguishable from non-existent ones. */
  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(
    @CurrentAuth() auth: AuthContext,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    if (!(await this.sessions.revokeForUser(auth.userId, id))) {
      throw new NotFoundException('Session not found');
    }
    if (id === auth.sessionId) {
      this.cookies.clearSession(res);
    }
  }
}
