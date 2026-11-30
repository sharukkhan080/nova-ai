import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type CreateMcpServerRequest,
  createMcpServerRequestSchema,
  MCP_PRESETS,
  type McpServerView,
  type McpSignInResponse,
  type UpdateMcpServerRequest,
  updateMcpServerRequestSchema,
} from '@nova/shared';
import type { Response } from 'express';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { Env } from '../config/env.schema.js';
import { McpService } from './mcp.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/*
 * The caller's MCP connections. Session required and CSRF on writes (global
 * guards); scoped to the session's user. Tokens are write-only.
 */
@Controller('mcp')
export class McpController {
  private readonly origin: string;

  constructor(
    private readonly mcp: McpService,
    config: ConfigService<Env, true>,
  ) {
    this.origin = config.get('APP_ORIGIN', { infer: true }).replace(/\/+$/, '');
  }

  @Get('presets')
  presets() {
    return { presets: MCP_PRESETS };
  }

  @Get('servers')
  async servers(@CurrentAuth() auth: AuthContext): Promise<{ servers: McpServerView[] }> {
    return { servers: await this.mcp.servers(auth.userId) };
  }

  @Post('servers')
  async add(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createMcpServerRequestSchema)) body: CreateMcpServerRequest,
  ): Promise<{ server: McpServerView }> {
    return { server: await this.mcp.add(auth.userId, body) };
  }

  @Patch('servers/:id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateMcpServerRequestSchema)) body: UpdateMcpServerRequest,
  ): Promise<{ server: McpServerView }> {
    return { server: await this.mcp.update(auth.userId, id, body) };
  }

  @Post('servers/:id/check')
  @HttpCode(HttpStatus.OK)
  async check(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ server: McpServerView }> {
    return { server: await this.mcp.check(auth.userId, id) };
  }

  /** Starts a browser sign-in: the web app opens `url` (null: already signed in). */
  @Post('servers/:id/sign-in')
  @HttpCode(HttpStatus.OK)
  signIn(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<McpSignInResponse> {
    return this.mcp.signIn(auth.userId, id);
  }

  @Post('servers/:id/sign-out')
  @HttpCode(HttpStatus.OK)
  async signOut(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ server: McpServerView }> {
    return { server: await this.mcp.signOut(auth.userId, id) };
  }

  /**
   * Where the server's sign-in sends the browser back. A top-level GET in the
   * same browser, so the user's session applies; the state ties it to the
   * connection that started it. Always ends on Settings with the outcome.
   */
  @Get('oauth/callback')
  async callback(
    @CurrentAuth() auth: AuthContext,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const back = (params: Record<string, string>) =>
      res.redirect(
        HttpStatus.SEE_OTHER,
        `${this.origin}/settings?${new URLSearchParams(params).toString()}#connections`,
      );
    if (error || !code || !state) {
      back({ mcp: 'failed', reason: error === 'access_denied' ? 'denied' : 'incomplete' });
      return;
    }
    try {
      const server = await this.mcp.completeSignIn(auth.userId, code, state);
      back({ mcp: server.lastError ? 'failed' : 'signed-in', name: server.name });
    } catch (e) {
      back({
        mcp: 'failed',
        reason: e instanceof BadRequestException ? e.message : 'Sign-in failed.',
      });
    }
  }

  @Delete('servers/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.mcp.remove(auth.userId, id);
  }
}
