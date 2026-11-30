import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import {
  type ConversationDetail,
  type ConversationList,
  type ConversationSummary,
  type CreateConversationRequest,
  createConversationRequestSchema,
  type SendMessageRequest,
  sendMessageRequestSchema,
  type UpdateConversationRequest,
  updateConversationRequestSchema,
} from '@nova/shared';
import type { Response } from 'express';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ChatGenerationService } from './chat-generation.service.js';
import { GenerationRateLimiter } from '../ai/generation-rate-limiter.js';
import { ConversationsService } from './conversations.service.js';
import { SseWriter } from './sse.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * The caller's conversations. Every route requires a session (global guard),
 * state-changing routes require CSRF tokens (global guard), and every lookup
 * is scoped to the session's user.
 */
@Controller('conversations')
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly generation: ChatGenerationService,
    private readonly rateLimiter: GenerationRateLimiter,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext): Promise<ConversationList> {
    return { conversations: await this.conversations.list(auth.userId) };
  }

  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createConversationRequestSchema)) body: CreateConversationRequest,
  ): Promise<{ conversation: ConversationSummary }> {
    return { conversation: await this.conversations.create(auth.userId, body) };
  }

  @Get(':id')
  detail(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<ConversationDetail> {
    return this.conversations.detail(auth.userId, id);
  }

  @Patch(':id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateConversationRequestSchema)) body: UpdateConversationRequest,
  ): Promise<{ conversation: ConversationSummary }> {
    return { conversation: await this.conversations.update(auth.userId, id, body) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    await this.conversations.delete(auth.userId, id);
  }

  /** Sends a user message and streams the reply as Server-Sent Events. */
  @Post(':id/messages')
  async send(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(sendMessageRequestSchema)) body: SendMessageRequest,
    @Res() res: Response,
  ): Promise<void> {
    this.limit(auth.userId, res);
    // Validation, ownership, privacy and availability errors are thrown here,
    // before the stream starts, and reach the client as normal JSON errors.
    const prepared = await this.generation.prepareSend(
      auth.userId,
      id,
      body.content,
      body.clientMessageId,
    );
    await this.generation.run(prepared, new SseWriter(res));
  }

  /** Re-generates the latest failed/stopped/interrupted reply, streaming like `send`. */
  @Post(':id/messages/:messageId/retry')
  async retry(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Param('messageId', uuid) messageId: string,
    @Res() res: Response,
  ): Promise<void> {
    this.limit(auth.userId, res);
    const prepared = await this.generation.prepareRetry(auth.userId, id, messageId);
    await this.generation.run(prepared, new SseWriter(res));
  }

  @Post(':id/messages/:messageId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancel(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Param('messageId', uuid) messageId: string,
  ): Promise<void> {
    if (!(await this.generation.cancel(auth.userId, id, messageId))) {
      throw new ConflictException('This reply is not being generated');
    }
  }

  private limit(userId: string, res: Response): void {
    const retryAfter = this.rateLimiter.consume(userId);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      throw new HttpException(
        'Too many messages. Please wait and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
