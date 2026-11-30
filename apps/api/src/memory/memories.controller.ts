import {
  Body,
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
  Query,
  Res,
} from '@nestjs/common';
import {
  type IdeaGroups,
  type ApproveMemoryRequest,
  approveMemoryRequestSchema,
  type CreateMemoryRequest,
  createMemoryRequestSchema,
  type MemoryExport,
  type MemoryListQuery,
  memoryListQuerySchema,
  type ProposeMemoriesResponse,
  type UpdateMemoryRequest,
  updateMemoryRequestSchema,
  type Memory,
} from '@nova/shared';
import type { Response } from 'express';
import { GenerationRateLimiter } from '../ai/generation-rate-limiter.js';
import { CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthContext } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { RecallService } from '../recall/recall.service.js';
import { MemoriesService } from './memories.service.js';
import { MemoryProposalService } from './memory-proposal.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

/**
 * The caller's memories. Session required (global guard), CSRF on every
 * state-changing route (global guard), and every query scoped to the caller.
 */
@Controller('memories')
export class MemoriesController {
  constructor(
    private readonly memories: MemoriesService,
    private readonly recall: RecallService,
  ) {}

  /** The user's ideas, grouped by meaning (local embeddings). */
  @Get('ideas')
  async ideas(@CurrentAuth() auth: AuthContext): Promise<IdeaGroups> {
    const all = await this.memories.list(auth.userId, { status: 'approved' });
    const ideas = all.filter((m) => m.category === 'idea');
    const { groups, semantic } = await this.recall.ideaGroups(auth.userId, ideas);
    return { groups: groups.map((memories) => ({ memories })), semantic };
  }

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(memoryListQuerySchema)) query: MemoryListQuery,
  ): Promise<{ memories: Memory[] }> {
    return { memories: await this.memories.list(auth.userId, query) };
  }

  /** All of the caller's memories (every status) as a downloadable JSON file. */
  @Get('export')
  async export(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MemoryExport> {
    const body = await this.memories.export(auth.userId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nova-memories-${body.exportedAt.slice(0, 10)}.json"`,
    );
    return body;
  }

  @Get(':id')
  async get(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ memory: Memory }> {
    return { memory: await this.memories.get(auth.userId, id) };
  }

  /** A memory the user writes themselves (approved immediately). */
  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createMemoryRequestSchema)) body: CreateMemoryRequest,
  ): Promise<{ memory: Memory }> {
    return { memory: await this.memories.create(auth.userId, body) };
  }

  @Patch(':id')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateMemoryRequestSchema)) body: UpdateMemoryRequest,
  ): Promise<{ memory: Memory }> {
    return { memory: await this.memories.update(auth.userId, id, body) };
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  async approve(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(approveMemoryRequestSchema)) body: ApproveMemoryRequest,
  ): Promise<{ memory: Memory }> {
    return { memory: await this.memories.approve(auth.userId, id, body) };
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  async reject(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
  ): Promise<{ memory: Memory }> {
    return { memory: await this.memories.reject(auth.userId, id) };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    await this.memories.remove(auth.userId, id);
  }
}

/** "Suggest memories" from one of the caller's conversations. */
@Controller('conversations')
export class MemoryProposalsController {
  constructor(
    private readonly proposals: MemoryProposalService,
    private readonly rateLimiter: GenerationRateLimiter,
  ) {}

  @Post(':id/memory-proposals')
  @HttpCode(HttpStatus.OK)
  async propose(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProposeMemoriesResponse> {
    const retryAfter = this.rateLimiter.consume(auth.userId);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      throw new HttpException(
        'Too many requests. Please wait and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.proposals.propose(auth.userId, id);
  }
}
