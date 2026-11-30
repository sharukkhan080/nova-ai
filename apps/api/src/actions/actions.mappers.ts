import type { ActionEventView, ActionView } from '@nova/shared';
import type { Action, ActionEvent } from '../generated/prisma/client.js';

type JsonObject = Record<string, unknown>;

export function toActionView(a: Action): ActionView {
  return {
    id: a.id,
    tool: a.tool,
    toolVersion: a.toolVersion,
    risk: a.risk,
    status: a.status,
    // Present only while pending (enforced by a CHECK constraint).
    args: a.status === 'pending_approval' ? (a.args as JsonObject | null) : null,
    argsHash: a.argsHash,
    effects: a.effects as JsonObject,
    result: a.result as JsonObject | null,
    errorCode: a.errorCode,
    conversationId: a.conversationId,
    messageId: a.messageId,
    createdAt: a.createdAt.toISOString(),
    expiresAt: a.expiresAt?.toISOString() ?? null,
    autoApproved: a.autoApproved,
    decidedAt: a.decidedAt?.toISOString() ?? null,
    executedAt: a.executedAt?.toISOString() ?? null,
  };
}

export function toActionEventView(e: ActionEvent): ActionEventView {
  return { type: e.type, actor: e.actor, at: e.at.toISOString(), detail: e.detail as JsonObject };
}
