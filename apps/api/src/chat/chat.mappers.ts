import type { ChatMessage, ConversationSummary, ProviderId, UsedMemory } from '@nova/shared';
import type { Conversation, Message } from '../generated/prisma/client.js';

export function toConversationSummary(c: Conversation): ConversationSummary {
  return {
    id: c.id,
    title: c.title,
    privacyMode: c.privacyMode,
    provider: c.provider as ProviderId,
    model: c.model,
    useMemories: c.useMemories,
    toolsEnabled: c.toolsEnabled,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export function toChatMessage(m: Message, usedMemories: UsedMemory[] = []): ChatMessage {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    status: m.status,
    provider: (m.provider as ProviderId | null) ?? null,
    model: m.model,
    servedModel: m.servedModel,
    stopReason: m.stopReason,
    errorCode: m.errorCode,
    createdAt: m.createdAt.toISOString(),
    completedAt: m.completedAt?.toISOString() ?? null,
    usedMemories,
  };
}

/** Short title from the first user message (collapsed whitespace, ~60 chars). */
export function titleFromContent(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length <= 60 ? flat : `${flat.slice(0, 59).trimEnd()}…`;
}
