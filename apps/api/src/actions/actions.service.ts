import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ACTION_APPROVAL_TTL_MINUTES,
  type ActionDetail,
  type ActionListQuery,
  type ActionView,
  type AutonomySettings,
  type UpdateAutonomyRequest,
} from '@nova/shared';
import { hashOf } from '../common/canonical-json.js';
import { Clock } from '../common/clock.js';
import { Prisma } from '../generated/prisma/client.js';
import type {
  Action,
  ActionActor,
  ActionEventType,
  ActionRisk,
  ActionStatus,
} from '../generated/prisma/client.js';
import type { ToolSpec } from '../ai/llm-provider.js';
import { PlanningContext } from '../planning/planning-context.js';
import type { Db } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { toActionEventView, toActionView } from './actions.mappers.js';
import type { ToolContext, ToolResult, WriteTool } from './tool.js';
import { ToolError } from './tool.js';
import { boundOutput, ToolRegistry } from './tool-registry.js';
import { MAX_MCP_TOOLS, McpService, type McpTool } from '../mcp/mcp.service.js';
import { z } from 'zod';
import { defineTool, type Tool } from './tool.js';
import { selectTools } from '../mcp/tool-select.js';
import { GoogleService } from '../google/google.service.js';
import { GOOGLE_TOOL_NAMES, googleTools } from './google-tools.js';
import { inputSchemaOf } from './tool-registry.js';

/** Longest a tool may run (reads, and the change inside an approval). */
export const TOOL_TIMEOUT_MS = 5000;
/** Longest an external (MCP) tool may run. */
export const MCP_TOOL_TIMEOUT_MS = 35_000;
const EXPIRY_BATCH = 100;

/** Who or what asked for the action, from the server's point of view. */
export interface InvokeContext {
  /** From the authenticated session; never from tool arguments. */
  userId: string;
  conversationId?: string;
  messageId?: string;
  actor: Extract<ActionActor, 'user' | 'model'>;
}

export type InvokeResult =
  | { kind: 'read'; action: ActionView; output: Record<string, unknown> }
  | { kind: 'pending'; action: ActionView }
  /** Applied at once by the user's autonomy setting (approved by the system, undoable). */
  | { kind: 'executed'; action: ActionView };

/** How long an automatically applied change can still be undone. */
export const UNDO_WINDOW_MS = 24 * 60 * 60_000;

/** Raised inside an approval transaction when the action cannot be claimed. */
class NotClaimable extends Error {}

/**
 * Controlled tool execution. Reads run immediately; writes become pending
 * actions that only the owner can approve, within a 10-minute window.
 *
 * The status is the only lock: approval claims the pending row with SELECT …
 * FOR UPDATE and executes and finalises it in the same transaction, so
 * approval, rejection, expiry and conversation deletion can never act on the
 * same action twice. Arguments are stored only while pending and are cleared
 * in the statement that sets a final status (enforced by a CHECK constraint).
 *
 * Autonomy: an additive change (a new task, reminder or memory) proposed by
 * the model is approved by the system at once when the user's matching
 * setting is on — through the same claim-and-execute path, recorded as
 * "approved by system (autonomy)" and undoable for a day. Edits, completions,
 * date changes and bulk changes always wait for the user. A model's text is
 * never an approval.
 *
 * Nothing here depends on a transport: chat, REST and a future voice
 * interface use the same methods.
 */
@Injectable()
export class ActionsService {
  private readonly logger = new Logger(ActionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ToolRegistry,
    private readonly context: PlanningContext,
    private readonly clock: Clock,
    private readonly mcp: McpService,
    private readonly google: GoogleService,
  ) {
    this.googleTools = new Map(googleTools(google).map((t) => [t.name, t]));
  }

  /** Google Calendar and Gmail tools (offered when the user connected Google). */
  private readonly googleTools: Map<string, Tool>;

  /** Validates and runs a read, or records a write as a pending action. */
  async invoke(ctx: InvokeContext, name: string, rawArgs: unknown): Promise<InvokeResult> {
    const tool = await this.toolFor(ctx.userId, name);
    const input = this.registry.parse(tool, rawArgs);
    const limit = tool.timeoutMs ?? TOOL_TIMEOUT_MS;
    const toolCtx: ToolContext = {
      userId: ctx.userId,
      time: await this.context.forUser(ctx.userId),
      cloud: await this.isCloud(ctx.userId, ctx.conversationId),
      conversationId: ctx.conversationId,
    };
    const now = toolCtx.time.now;
    const base = {
      userId: ctx.userId,
      conversationId: ctx.conversationId ?? null,
      messageId: ctx.messageId ?? null,
      tool: tool.name,
      toolVersion: tool.version,
      risk: tool.risk,
      argsHash: hashOf({ tool: tool.name, version: tool.version, args: input }),
      createdAt: now,
    };

    if (tool.risk === 'read') {
      const effects = { kind: tool.name, fields: Object.keys(input as object).sort() };
      let output: Record<string, unknown>;
      try {
        output = boundOutput(await withTimeout(tool.run(toolCtx, input), limit));
      } catch (error) {
        if (error instanceof ToolError) {
          await this.prisma.$transaction(async (tx) => {
            await this.lockConversation(tx, ctx);
            const row = await tx.action.create({
              data: { ...base, status: 'failed', effects, errorCode: error.code, executedAt: now },
            });
            await this.events(tx, row, now, [
              ['requested', ctx.actor],
              ['failed', 'system', { code: error.code }],
            ]);
          });
        }
        throw error;
      }
      const action = await this.prisma.$transaction(async (tx) => {
        await this.lockConversation(tx, ctx);
        const row = await tx.action.create({
          data: {
            ...base,
            status: 'succeeded',
            effects,
            result: { truncated: output['truncated'] === true },
            executedAt: now,
          },
        });
        await this.events(tx, row, now, [
          ['requested', ctx.actor],
          ['succeeded', 'system'],
        ]);
        return row;
      });
      return { kind: 'read', action: toActionView(action), output };
    }

    const resourceHash = await withTimeout(
      tool.resourceHash(this.prisma, toolCtx, input, false),
      limit,
    );
    const effects = await withTimeout(tool.effects(this.prisma, toolCtx, input), limit);
    const action = await this.prisma.$transaction(async (tx) => {
      await this.lockConversation(tx, ctx);
      const row = await tx.action.create({
        data: {
          ...base,
          status: 'pending_approval',
          args: input as Prisma.InputJsonObject,
          resourceHash,
          effects: effects as Prisma.InputJsonObject,
          expiresAt: new Date(now.getTime() + ACTION_APPROVAL_TTL_MINUTES * 60_000),
        },
      });
      await this.events(tx, row, now, [['requested', ctx.actor]]);
      return row;
    });
    if (ctx.actor === 'model' && tool.autonomy && (await this.allows(ctx.userId, tool.autonomy))) {
      const done = await this.approve(ctx.userId, action.id, action.argsHash, 'autonomy');
      return { kind: 'executed', action: done };
    }
    return { kind: 'pending', action: toActionView(action) };
  }

  /** Whether the conversation may send content to the cloud (unknown: yes, the safe answer). */
  private async isCloud(userId: string, conversationId?: string): Promise<boolean> {
    if (!conversationId) return true;
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      select: { privacyMode: true },
    });
    return conversation?.privacyMode !== 'local_only';
  }

  /** The user's autonomy settings. */
  async autonomy(userId: string): Promise<AutonomySettings> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { autoSaveMemories: true, autoCreatePlans: true, cloudTools: true },
    });
    return user;
  }

  async updateAutonomy(userId: string, input: UpdateAutonomyRequest): Promise<AutonomySettings> {
    return this.prisma.user.update({
      where: { id: userId },
      data: input,
      select: { autoSaveMemories: true, autoCreatePlans: true, cloudTools: true },
    });
  }

  /** Whether a call to this tool would be applied automatically for this user. */
  async autoApplies(userId: string, name: string): Promise<boolean> {
    let tool;
    try {
      tool = await this.toolFor(userId, name);
    } catch {
      return false;
    }
    return tool.risk !== 'read' && !!tool.autonomy && (await this.allows(userId, tool.autonomy));
  }

  private async allows(userId: string, category: 'memories' | 'plans'): Promise<boolean> {
    const settings = await this.autonomy(userId);
    return category === 'memories' ? settings.autoSaveMemories : settings.autoCreatePlans;
  }

  /**
   * Undo of an automatically applied change (within a day): the tool reverses
   * it and the action becomes `undone`, in one transaction.
   */
  async undo(userId: string, id: string): Promise<ActionView> {
    const time = await this.context.forUser(userId);
    const row = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "actions" WHERE "id" = ${id}::uuid AND "user_id" = ${userId}::uuid FOR UPDATE`;
      if (claimed.length === 0) throw new NotFoundException('Action not found');
      const action = await tx.action.findUniqueOrThrow({ where: { id } });
      if (action.status !== 'succeeded' || !action.autoApproved) {
        throw new ConflictException('Only a change EVA applied automatically can be undone.');
      }
      if (!action.executedAt || time.now.getTime() - action.executedAt.getTime() > UNDO_WINDOW_MS) {
        throw new ConflictException('This change is too old to undo.');
      }
      let tool;
      try {
        tool = this.registry.get(action.tool);
      } catch {
        throw new ConflictException('This change can no longer be undone.');
      }
      if (tool.risk === 'read' || !tool.undo) {
        throw new ConflictException('This change can no longer be undone.');
      }
      await tool.undo(tx, { userId, time, cloud: true }, (action.result ?? {}) as ToolResult);
      await tx.action.update({ where: { id }, data: { status: 'undone' } });
      await this.events(tx, action, time.now, [['undone', 'user']]);
      return tx.action.findUniqueOrThrow({ where: { id } });
    });
    return toActionView(row);
  }

  /**
   * The owner approves a pending action. `argsHash` binds the approval to the
   * exact arguments shown. Outcomes:
   * - executed: `succeeded` with `approved` + `succeeded` events, atomically;
   * - permanent failure (stale record, invalid state): `failed`;
   * - temporary failure (timeout, database): everything rolls back, the action
   *   stays pending, an `attempt_failed` event is recorded and 503 is returned.
   */
  async approve(
    userId: string,
    id: string,
    argsHash: string,
    by: 'user' | 'autonomy' = 'user',
  ): Promise<ActionView> {
    const time = await this.context.forUser(userId);
    const now = time.now;
    try {
      const row = await this.prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${TOOL_TIMEOUT_MS}ms'`);
          const claimed = await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM "actions"
            WHERE "id" = ${id}::uuid AND "user_id" = ${userId}::uuid
              AND "status" = 'pending_approval' AND "expires_at" > ${now}
              AND "args_hash" = ${argsHash}
            FOR UPDATE`;
          if (claimed.length === 0) throw new NotClaimable();
          const action = await tx.action.findUniqueOrThrow({ where: { id } });

          const { tool, input } = await this.revalidate(action);
          const toolCtx: ToolContext = {
            userId,
            time,
            cloud: true,
            conversationId: action.conversationId ?? undefined,
          };
          const current = await tool.resourceHash(tx, toolCtx, input, true);
          if (current !== action.resourceHash) {
            throw new ToolError(
              'stale_resource',
              'The record changed after this action was proposed',
            );
          }
          const result = await withTimeout(
            tool.execute(tx, toolCtx, input),
            tool.timeoutMs ?? TOOL_TIMEOUT_MS,
          );

          const { count } = await tx.action.updateMany({
            where: { id, userId, status: 'pending_approval' },
            data: {
              status: 'succeeded',
              args: Prisma.DbNull,
              result: result as Prisma.InputJsonObject,
              autoApproved: by === 'autonomy',
              decidedAt: now,
              executedAt: now,
            },
          });
          if (count !== 1) throw new Error('Action claim lost');
          await this.events(tx, action, now, [
            by === 'autonomy'
              ? ['approved', 'system', { policy: 'autonomy' }]
              : ['approved', 'user'],
            ['succeeded', 'system'],
          ]);
          return tx.action.findUniqueOrThrow({ where: { id } });
        },
        // External (MCP) tools may take longer than EVA's own.
        { maxWait: TOOL_TIMEOUT_MS, timeout: MCP_TOOL_TIMEOUT_MS + TOOL_TIMEOUT_MS * 2 },
      );
      return toActionView(row);
    } catch (error) {
      if (error instanceof NotClaimable) throw await this.notClaimable(userId, id, now);
      if (isPermanent(error)) {
        const code = error instanceof ToolError ? error.code : 'precondition_failed';
        return toActionView(await this.fail(userId, id, now, code));
      }
      await this.recordAttemptFailure(userId, id, now, error);
      throw new ServiceUnavailableException(
        'The action could not be completed right now. It is still pending; try again.',
      );
    }
  }

  /** The owner rejects a pending action. Nothing is executed. */
  async reject(userId: string, id: string): Promise<ActionView> {
    const now = this.clock.now();
    const row = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.action.updateMany({
        where: { id, userId, status: 'pending_approval' },
        data: { status: 'rejected', args: Prisma.DbNull, decidedAt: now },
      });
      if (count !== 1) return null;
      const action = await tx.action.findUniqueOrThrow({ where: { id } });
      await this.events(tx, action, now, [['rejected', 'user']]);
      return action;
    });
    if (!row) throw await this.notClaimable(userId, id, now);
    return toActionView(row);
  }

  /** Marks pending actions past their approval window as expired. Returns how many. */
  async expireDue(now: Date = this.clock.now()): Promise<number> {
    let total = 0;
    for (;;) {
      const count = await this.prisma.$transaction(async (tx) => {
        const due = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "actions"
          WHERE "status" = 'pending_approval' AND "expires_at" <= ${now}
          ORDER BY "expires_at"
          LIMIT ${EXPIRY_BATCH}
          FOR UPDATE SKIP LOCKED`;
        return this.finalise(
          tx,
          due.map((d) => d.id),
          now,
          'expired',
          null,
          'expired',
          {},
        );
      });
      total += count;
      if (count < EXPIRY_BATCH) break;
    }
    return total;
  }

  /**
   * Called inside the conversation-deletion transaction: pending actions from
   * that conversation are rejected (never executed). Audit rows are kept.
   */
  /**
   * Called when a reply is regenerated: the pending changes it proposed are
   * rejected so the retry cannot leave duplicates waiting for approval.
   */
  async rejectPendingForMessage(
    tx: Db,
    userId: string,
    messageId: string,
    now: Date = this.clock.now(),
  ): Promise<number> {
    const pending = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "actions"
      WHERE "user_id" = ${userId}::uuid AND "message_id" = ${messageId}::uuid
        AND "status" = 'pending_approval'
      FOR UPDATE`;
    return this.finalise(
      tx,
      pending.map((p) => p.id),
      now,
      'rejected',
      'reply_retried',
      'rejected',
      { reason: 'reply_retried' },
    );
  }

  async rejectPendingForConversation(
    tx: Db,
    userId: string,
    conversationId: string,
    now: Date = this.clock.now(),
  ): Promise<number> {
    const pending = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "actions"
      WHERE "user_id" = ${userId}::uuid AND "conversation_id" = ${conversationId}::uuid
        AND "status" = 'pending_approval'
      FOR UPDATE`;
    return this.finalise(
      tx,
      pending.map((p) => p.id),
      now,
      'rejected',
      'conversation_deleted',
      'rejected',
      {
        reason: 'conversation_deleted',
      },
    );
  }

  async list(userId: string, query: ActionListQuery): Promise<ActionView[]> {
    const rows = await this.prisma.action.findMany({
      where: { userId, status: query.status, conversationId: query.conversationId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map(toActionView);
  }

  async get(userId: string, id: string): Promise<ActionDetail> {
    const action = await this.prisma.action.findFirst({
      where: { id, userId },
      include: { events: { orderBy: { at: 'asc' } } },
    });
    if (!action) throw new NotFoundException('Action not found');
    return { action: toActionView(action), events: action.events.map(toActionEventView) };
  }

  /**
   * Tool definitions offered to a model (only when tools are on and supported):
   * EVA's own, plus the user's MCP tools allowed in this conversation.
   */
  async toolSpecs(
    userId: string,
    options: { localOnly: boolean; query?: string },
  ): Promise<ToolSpec[]> {
    const all = await this.mcp.toolsFor(userId, options).catch(() => []);
    // The user's connections: all of their tools, or (beyond the limit) the ones that
    // match the question, so a large server (GitHub: 46 tools) keeps its relevant ones.
    const mcp =
      all.length <= MAX_MCP_TOOLS
        ? all
        : (() => {
            const picked = selectTools(all, options.query ?? '', MAX_MCP_TOOLS);
            return picked.length > 0 ? picked : all.slice(0, MAX_MCP_TOOLS);
          })();
    // Google: only once connected, and only where content may leave this computer.
    const google =
      !options.localOnly && (await this.google.connected(userId).catch(() => false))
        ? [...this.googleTools.values()].map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: inputSchemaOf(t),
          }))
        : [];
    return [...this.registry.specs(options), ...google, ...mcp.map(toSpec)];
  }

  /** Risk level of a tool (EVA's or one of the user's MCP tools), or null if there is none. */
  async riskOf(userId: string, name: string): Promise<ActionRisk | null> {
    try {
      return (await this.toolFor(userId, name)).risk;
    } catch {
      return null;
    }
  }

  /** A registered tool, or one of the user's MCP tools wrapped as a EVA tool. */
  private async toolFor(userId: string, name: string): Promise<Tool> {
    const googleTool = GOOGLE_TOOL_NAMES.has(name) ? this.googleTools.get(name) : undefined;
    if (googleTool) return googleTool;
    try {
      return this.registry.get(name);
    } catch (error) {
      const external = await this.mcp.find(userId, name).catch(() => null);
      if (!external) throw error;
      return this.mcpTool(external);
    }
  }

  /**
   * An MCP tool as a EVA tool: read-only ones run at once; everything else
   * waits for approval and runs on the server when approved. Effects name the
   * server and tool only; output is untrusted text for the model.
   */
  private mcpTool(t: McpTool): Tool {
    const input = z
      .record(z.string(), z.unknown())
      .refine((v) => JSON.stringify(v).length <= 16_000, 'Arguments are too large');
    const timeout = MCP_TOOL_TIMEOUT_MS;
    if (t.readOnly) {
      return defineTool({
        name: t.name,
        version: 1,
        risk: 'read',
        description: t.description,
        input,
        timeoutMs: timeout,
        run: async (ctx, args) => {
          const r = await this.mcp.call(ctx.userId, t, args);
          if (r.isError) throw new ToolError('precondition_failed', r.text.slice(0, 300));
          return { server: t.serverName, result: r.text };
        },
      });
    }
    return defineTool({
      name: t.name,
      version: 1,
      risk: 'write',
      description: t.description,
      input,
      timeoutMs: timeout,
      resourceHash: () => Promise.resolve(null),
      effects: () => Promise.resolve({ kind: 'mcp', server: t.serverName, tool: t.serverTool }),
      execute: async (_db, ctx, args) => {
        const r = await this.mcp.call(ctx.userId, t, args);
        if (r.isError) throw new ToolError('precondition_failed', 'The server reported an error');
        return { done: true, server: t.serverName };
      },
    });
  }

  /**
   * Recent actions of a conversation for the model's context: tool names and
   * statuses only (no arguments or record text).
   */
  async recentForConversation(
    userId: string,
    conversationId: string,
  ): Promise<{ tool: string; status: ActionStatus; id: string }[]> {
    const rows = await this.prisma.action.findMany({
      where: { userId, conversationId, risk: { not: 'read' } },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, tool: true, status: true },
    });
    return rows.reverse();
  }

  /** EVA's tools, without ones that are switched off on this server (offered nowhere). */
  catalog() {
    return this.registry
      .list()
      .filter(
        (tool) =>
          !tool.offered || tool.offered({ localOnly: false }) || tool.offered({ localOnly: true }),
      )
      .map(({ name, version, risk, description }) => ({ name, version, risk, description }));
  }

  /** The stored arguments must still be valid for the same tool version. */
  private async revalidate(action: Action): Promise<{ tool: WriteTool<unknown>; input: unknown }> {
    let tool;
    try {
      tool = await this.toolFor(action.userId, action.tool);
    } catch {
      throw new ToolError('tool_unavailable', 'This tool is no longer available');
    }
    if (tool.risk === 'read' || tool.version !== action.toolVersion) {
      throw new ToolError(
        'tool_unavailable',
        'This tool has changed since the action was proposed',
      );
    }
    const input = this.registry.parse(tool, action.args);
    if (hashOf({ tool: tool.name, version: tool.version, args: input }) !== action.argsHash) {
      throw new ToolError('invalid_arguments', 'Stored arguments do not match the approval');
    }
    return { tool, input };
  }

  /** Permanent failure: final `failed`, args cleared, `approved` + `failed` events. */
  private async fail(userId: string, id: string, now: Date, code: string): Promise<Action> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.action.updateMany({
        where: { id, userId, status: 'pending_approval' },
        data: { status: 'failed', args: Prisma.DbNull, errorCode: code, decidedAt: now },
      });
      const action = await tx.action.findUniqueOrThrow({ where: { id } });
      if (count === 1) {
        await this.events(tx, action, now, [
          ['approved', 'user'],
          ['failed', 'system', { code }],
        ]);
      }
      return action;
    });
  }

  /** Temporary failure: the action stays pending; only an `attempt_failed` event is added. */
  private async recordAttemptFailure(userId: string, id: string, now: Date, error: unknown) {
    const code = error instanceof ToolError ? error.code : 'temporary';
    this.logger.warn(
      `Action attempt failed (${code}): ${error instanceof Error ? error.name : 'unknown'}`,
    );
    try {
      await this.prisma.$transaction(async (tx) => {
        const action = await tx.action.findFirst({
          where: { id, userId, status: 'pending_approval' },
        });
        if (action) await this.events(tx, action, now, [['attempt_failed', 'system', { code }]]);
      });
    } catch {
      this.logger.warn('Could not record the failed attempt');
    }
  }

  /** Why an action could not be approved/rejected: 404 if not the caller's, 409 otherwise. */
  private async notClaimable(userId: string, id: string, now: Date): Promise<HttpException> {
    const action = await this.prisma.action.findFirst({ where: { id, userId } });
    if (!action) return new NotFoundException('Action not found');
    if (action.status === 'pending_approval' && action.expiresAt && action.expiresAt <= now) {
      await this.expireDue(now);
      return new ConflictException({ message: 'This action has expired', status: 'expired' });
    }
    if (action.status === 'pending_approval') {
      return new ConflictException({
        message: 'The approval does not match this action',
        status: action.status,
      });
    }
    return new ConflictException({
      message: `This action is already ${action.status}`,
      status: action.status,
    });
  }

  /** Moves locked pending actions to a final state, clearing their args, with one event each. */
  private async finalise(
    tx: Db,
    ids: string[],
    now: Date,
    status: 'expired' | 'rejected',
    errorCode: string | null,
    event: ActionEventType,
    detail: Record<string, string>,
  ): Promise<number> {
    if (ids.length === 0) return 0;
    const { count } = await tx.action.updateMany({
      where: { id: { in: ids }, status: 'pending_approval' },
      data: { status, args: Prisma.DbNull, errorCode, decidedAt: now },
    });
    const rows = await tx.action.findMany({
      where: { id: { in: ids }, status },
      select: { id: true, userId: true },
    });
    await tx.actionEvent.createMany({
      data: rows.map((r) => ({
        actionId: r.id,
        userId: r.userId,
        type: event,
        actor: 'system' as const,
        detail,
        at: now,
      })),
    });
    return count;
  }

  private async events(
    tx: Db,
    action: Pick<Action, 'id' | 'userId'>,
    at: Date,
    events: [ActionEventType, ActionActor, Record<string, string>?][],
  ): Promise<void> {
    await tx.actionEvent.createMany({
      data: events.map(([type, actor, detail], i) => ({
        actionId: action.id,
        userId: action.userId,
        type,
        actor,
        detail: detail ?? {},
        at: new Date(at.getTime() + i), // keeps the order when listed by time
      })),
    });
  }

  /**
   * Holds the requesting conversation for the insert, so an action cannot be
   * recorded for a conversation that is being deleted (deletion rejects
   * pending actions in the same transaction as the delete).
   */
  private async lockConversation(tx: Db, ctx: InvokeContext): Promise<void> {
    if (!ctx.conversationId) return;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "conversations"
      WHERE "id" = ${ctx.conversationId}::uuid AND "user_id" = ${ctx.userId}::uuid
      FOR KEY SHARE`;
    if (rows.length === 0) throw new NotFoundException('Conversation not found');
  }
}

/** Failures that will not succeed on retry: the action is finalised as `failed`. */
function isPermanent(error: unknown): boolean {
  if (error instanceof ToolError) return error.code !== 'timeout';
  return error instanceof HttpException && error.getStatus() >= 400 && error.getStatus() < 500;
}

export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ToolError('timeout', 'The tool took too long')), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** An MCP tool as offered to the model (changes say they need approval). */
function toSpec(t: McpTool): ToolSpec {
  return {
    name: t.name,
    description: t.readOnly ? t.description : `${t.description} (needs the user’s approval)`,
    inputSchema: t.inputSchema,
  };
}
