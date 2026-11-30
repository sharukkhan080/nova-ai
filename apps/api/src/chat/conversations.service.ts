import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type {
  ChatMessage,
  ConversationDetail,
  ConversationSummary,
  CreateConversationRequest,
  PrivacyMode,
  ProviderId,
  UpdateConversationRequest,
} from '@nova/shared';
import { ActionsService } from '../actions/actions.service.js';
import { isProviderAllowed } from '../ai/privacy.js';
import type { LlmProvider } from '../ai/llm-provider.js';
import { ProviderRegistry } from '../ai/provider-registry.js';
import type { Conversation } from '../generated/prisma/client.js';
import { MemoryContextService } from '../memory/memory-context.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toChatMessage, toConversationSummary } from './chat.mappers.js';

export const DEFAULT_TITLE = 'New conversation';

/**
 * Conversations and their messages. Every method takes the owner's userId
 * (from the session) and filters by it; a conversation owned by someone else
 * is indistinguishable from one that does not exist (404).
 */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly memoryContext: MemoryContextService,
    private readonly actions: ActionsService,
  ) {}

  async list(userId: string): Promise<ConversationSummary[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return rows.map(toConversationSummary);
  }

  async getOwned(userId: string, id: string): Promise<Conversation> {
    const conversation = await this.prisma.conversation.findFirst({ where: { id, userId } });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return conversation;
  }

  async detail(userId: string, id: string): Promise<ConversationDetail> {
    const conversation = await this.getOwned(userId, id);
    return {
      conversation: toConversationSummary(conversation),
      messages: await this.messages(userId, id),
    };
  }

  async messages(userId: string, conversationId: string): Promise<ChatMessage[]> {
    const rows = await this.prisma.message.findMany({
      where: { conversationId, userId },
      orderBy: { seq: 'asc' },
    });
    const usage = await this.memoryContext.usageForMessages(
      userId,
      rows.filter((m) => m.role === 'assistant').map((m) => m.id),
    );
    return rows.map((m) => toChatMessage(m, usage.get(m.id) ?? []));
  }

  async create(userId: string, input: CreateConversationRequest): Promise<ConversationSummary> {
    const provider = this.validateSelection(input.privacyMode, input.provider, input.model);
    // Tools start on where data stays on this machine (a local-only conversation), or
    // in a cloud conversation once the user has consented to that for all of them
    // (Settings → Autonomy). Always only for models that report tool support.
    const allowed =
      input.privacyMode === 'local_only' ||
      (
        await this.prisma.user.findUnique({
          where: { id: userId },
          select: { cloudTools: true },
        })
      )?.cloudTools === true;
    const toolsEnabled = allowed && (await provider.supportsTools(input.model));
    const conversation = await this.prisma.conversation.create({
      data: {
        userId,
        title: input.title ?? DEFAULT_TITLE,
        privacyMode: input.privacyMode,
        provider: input.provider,
        model: input.model,
        toolsEnabled,
      },
    });
    return toConversationSummary(conversation);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateConversationRequest,
  ): Promise<ConversationSummary> {
    const current = await this.getOwned(userId, id);
    const provider = input.provider ?? (current.provider as ProviderId);
    if (input.provider && input.provider !== current.provider && !input.model) {
      throw new BadRequestException('Choose a model when changing the provider');
    }
    const model = input.model ?? current.model;
    this.validateSelection(current.privacyMode, provider, model);
    if (
      input.toolsEnabled === true &&
      !current.toolsEnabled &&
      current.privacyMode === 'cloud_allowed' &&
      input.confirmCloudToolData !== true
    ) {
      throw new BadRequestException(
        'Turning on tools in a cloud conversation sends your tasks, goals and reminders to the cloud provider. Confirm to continue.',
      );
    }

    const { count } = await this.prisma.conversation.updateMany({
      where: { id, userId },
      data: {
        provider,
        model,
        ...(input.title ? { title: input.title } : {}),
        ...(input.useMemories !== undefined ? { useMemories: input.useMemories } : {}),
        ...(input.toolsEnabled !== undefined ? { toolsEnabled: input.toolsEnabled } : {}),
      },
    });
    if (count !== 1) throw new NotFoundException('Conversation not found');
    return toConversationSummary(await this.getOwned(userId, id));
  }

  /**
   * Deletes the conversation and its messages. In the same transaction, its
   * pending actions are rejected (never executed); their audit rows are kept.
   * The delete runs first so its row lock blocks a concurrent action proposal.
   */
  async delete(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.conversation.deleteMany({ where: { id, userId } });
      if (count !== 1) throw new NotFoundException('Conversation not found');
      await this.actions.rejectPendingForConversation(tx, userId, id);
    });
  }

  /** Provider must exist, accept the model, and be allowed by the privacy mode. */
  private validateSelection(
    privacyMode: PrivacyMode,
    providerId: ProviderId,
    model: string,
  ): LlmProvider {
    const provider = this.registry.find(providerId);
    if (!provider) throw new BadRequestException('Unknown provider');
    if (!isProviderAllowed(privacyMode, provider.locality)) {
      throw new BadRequestException(
        'Local-only conversations can only use local models; content would leave this computer.',
      );
    }
    if (!provider.acceptsModel(model)) {
      throw new BadRequestException('This model is not offered by the selected provider');
    }
    return provider;
  }
}
