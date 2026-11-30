import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MEMORY_MAX_PROPOSALS_PER_RUN, type ProposeMemoriesResponse } from '@nova/shared';
import { type LlmProvider, ProviderError } from '../ai/llm-provider.js';
import { readyProviderFor } from '../ai/provider-access.js';
import { ProviderRegistry } from '../ai/provider-registry.js';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MemoriesService } from './memories.service.js';
import {
  buildExtractionInput,
  EXTRACTION_SYSTEM_PROMPT,
  MalformedProposalsError,
  parseProposals,
  screenProposals,
} from './memory-proposals.js';

/** Pending suggestions a user may have waiting before EVA stops proposing more. */
export const MAX_PENDING_MEMORIES = 50;
const TRANSCRIPT_MESSAGES = 20;
const EXISTING_NOTES = 30;
// Local models on a CPU can be slow; the request is cancelled after this.
const EXTRACTION_TIMEOUT_MS = 180_000;

/**
 * "Suggest memories" for a conversation. Runs on the user's request only, uses
 * the conversation's own provider through the same privacy rule as chat (so a
 * local-only conversation never reaches the cloud), and stores results as
 * `pending` suggestions. Nothing is approved or changed automatically.
 */
@Injectable()
export class MemoryProposalService {
  private readonly logger = new Logger(MemoryProposalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly memories: MemoriesService,
  ) {}

  async propose(userId: string, conversationId: string): Promise<ProposeMemoriesResponse> {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');

    const pending = await this.prisma.memory.count({ where: { userId, status: 'pending' } });
    const room = Math.min(MEMORY_MAX_PROPOSALS_PER_RUN, MAX_PENDING_MEMORIES - pending);
    if (room <= 0) {
      throw new ConflictException('Review your waiting suggestions before asking for more.');
    }

    const transcript = (
      await this.prisma.message.findMany({
        where: { conversationId, userId, status: 'complete' },
        orderBy: { seq: 'desc' },
        take: TRANSCRIPT_MESSAGES,
        select: { role: true, content: true },
      })
    ).reverse();
    if (!transcript.some((m) => m.role === 'user')) {
      throw new BadRequestException('There is nothing in this conversation to learn from yet.');
    }

    const provider = await readyProviderFor(this.registry, conversation);

    const [existing, known] = await Promise.all([
      this.prisma.memory.findMany({
        where: {
          userId,
          status: 'approved',
          // A cloud provider never sees local-only memories, even as dedupe context.
          ...(conversation.privacyMode === 'cloud_allowed' ? { scope: 'any' as const } : {}),
        },
        orderBy: { updatedAt: 'desc' },
        take: EXISTING_NOTES,
        select: { id: true, content: true, category: true },
      }),
      this.prisma.memory.findMany({ where: { userId }, select: { normalizedContent: true } }),
    ]);
    const refs = existing.map((m, i) => ({ ref: `E${i + 1}`, ...m }));

    const reply = await this.complete(
      provider,
      conversation.model,
      buildExtractionInput(refs, transcript),
    );

    let parsed: ReturnType<typeof parseProposals>;
    try {
      parsed = parseProposals(reply);
    } catch (error) {
      if (error instanceof MalformedProposalsError) {
        this.logger.warn(`Unreadable memory suggestions from ${provider.id}: ${error.message}`);
        throw new BadGatewayException(
          'The model did not return suggestions in the expected format. Try again.',
        );
      }
      throw error;
    }

    const screened = screenProposals(parsed.items, {
      existingNormalized: new Set(known.map((k) => k.normalizedContent)),
      refToId: new Map(refs.map((r) => [r.ref, r.id])),
      limit: room,
      invalidSoFar: parsed.invalid,
    });

    const createdIds: string[] = [];
    for (const proposal of screened.accepted) {
      try {
        const row = await this.prisma.memory.create({
          data: {
            userId,
            content: proposal.content,
            normalizedContent: proposal.normalizedContent,
            category: proposal.category,
            status: 'pending',
            source: 'suggestion',
            // Suggestions from a local-only conversation stay local unless the user widens them.
            scope: conversation.privacyMode === 'local_only' ? 'local_only' : 'any',
            sourceConversationId: conversation.id,
            sourceTitle: conversation.title,
            conflictsWithId: proposal.conflictsWithId,
          },
          select: { id: true },
        });
        createdIds.push(row.id);
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          screened.skipped.duplicate++; // created concurrently
          continue;
        }
        throw error;
      }
    }

    this.logger.log(
      `Memory suggestions: conversation=${conversation.id} provider=${provider.id} created=${createdIds.length} ` +
        `skipped=${JSON.stringify(screened.skipped)}`,
    );
    const proposals = await this.memories.list(userId, { status: 'pending' });
    return {
      // In the order the model suggested them.
      proposals: createdIds.flatMap((id) => proposals.filter((p) => p.id === id)),
      skipped: screened.skipped,
    };
  }

  /** Runs the extraction prompt to completion (non-streaming use of the provider). */
  private async complete(provider: LlmProvider, model: string, input: string): Promise<string> {
    let text = '';
    try {
      for await (const event of provider.streamChat({
        model,
        system: EXTRACTION_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: input }],
        json: true,
        signal: AbortSignal.timeout(EXTRACTION_TIMEOUT_MS),
      })) {
        if (event.type === 'delta') text += event.text;
      }
    } catch (error) {
      const failure = error instanceof ProviderError ? error : new ProviderError('provider_error');
      this.logger.warn(
        `Memory suggestion request failed: provider=${provider.id} code=${failure.code}`,
      );
      if (failure.code === 'provider_disabled' || failure.code === 'provider_unreachable') {
        throw new ServiceUnavailableException(failure.message);
      }
      throw new BadGatewayException(failure.message);
    }
    return text;
  }
}
