import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  type ActionDetail,
  type ActionList,
  type ActionListQuery,
  actionListQuerySchema,
  type ActionView,
  type ApproveActionRequest,
  approveActionRequestSchema,
  type AutonomySettings,
  type ToolCatalog,
  type UpdateAutonomyRequest,
  updateAutonomyRequestSchema,
} from '@nova/shared';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ActionsService } from './actions.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/*
 * The caller's actions. Session required (global guard), CSRF on approve and
 * reject (global guard), every lookup scoped to the session's user. There is
 * deliberately no route that creates or executes an action directly: actions
 * are only proposed by the server-side tool flow and approved here (or by the
 * user's own autonomy setting, for additive changes).
 */
@Controller()
export class ActionsController {
  constructor(private readonly actions: ActionsService) {}

  @Get('tools')
  tools(): ToolCatalog {
    return { tools: this.actions.catalog() };
  }

  @Get('actions')
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(actionListQuerySchema)) query: ActionListQuery,
  ): Promise<ActionList> {
    return { actions: await this.actions.list(auth.userId, query) };
  }

  @Get('actions/:id')
  get(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<ActionDetail> {
    return this.actions.get(auth.userId, id);
  }

  @Post('actions/:id/approve')
  @HttpCode(HttpStatus.OK)
  async approve(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(approveActionRequestSchema)) body: ApproveActionRequest,
  ): Promise<{ action: ActionView }> {
    return { action: await this.actions.approve(auth.userId, id, body.argsHash) };
  }

  /** Undo of a change EVA applied automatically (your autonomy setting), within a day. */
  @Post('actions/:id/undo')
  @HttpCode(HttpStatus.OK)
  async undo(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ action: ActionView }> {
    return { action: await this.actions.undo(auth.userId, id) };
  }

  /** Which changes EVA may apply without asking. */
  @Get('autonomy')
  autonomy(@CurrentAuth() auth: AuthContext): Promise<AutonomySettings> {
    return this.actions.autonomy(auth.userId);
  }

  @Patch('autonomy')
  updateAutonomy(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateAutonomyRequestSchema)) body: UpdateAutonomyRequest,
  ): Promise<AutonomySettings> {
    return this.actions.updateAutonomy(auth.userId, body);
  }

  @Post('actions/:id/reject')
  @HttpCode(HttpStatus.OK)
  async reject(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ action: ActionView }> {
    return { action: await this.actions.reject(auth.userId, id) };
  }
}
