import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ConfigService } from '@nestjs/config';
import type { ChatMessage, StreamToolEvent, UsedMemory } from '@nova/shared';
import { isWelcomePhrase, WELCOME_TEAM } from '@nova/shared';
import { ActionsService } from '../actions/actions.service.js';
import { ToolError } from '../actions/tool.js';
import {
  type ChatStreamEvent,
  type ChatTurn,
  type LlmProvider,
  ProviderError,
  type ToolCall,
  type ToolResult,
  type ToolSpec,
} from '../ai/llm-provider.js';
import { readyProviderFor } from '../ai/provider-access.js';
import { ProviderRegistry } from '../ai/provider-registry.js';
import type { Env } from '../config/env.schema.js';
import { type Conversation, type Message, Prisma } from '../generated/prisma/client.js';
import { MemoryContextService } from '../memory/memory-context.service.js';
import { SavedAnswers } from './saved-answers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { titleFromContent, toChatMessage } from './chat.mappers.js';
import { ConversationsService, DEFAULT_TITLE } from './conversations.service.js';
import { buildHistory, SYSTEM_PROMPT, TOOLS_SYSTEM_PROMPT } from './history.js';
import type { SseWriter } from './sse.js';

/** Partial output is written to the database at most this often while streaming. */
const PERSIST_INTERVAL_MS = 1000;
const MAX_ACTIVE_PER_USER = 3;
const RETRYABLE_STATUSES = ['error', 'cancelled', 'interrupted'] as const;

/** Tool rounds per reply (each a model request that may call tools), then a text-only answer. */
export const MAX_TOOL_ROUNDS = 4;
/** Tool calls run per round; further calls in the same round are refused. */
export const MAX_CALLS_PER_ROUND = 5;
/** Changes (write/bulk tools) a single reply may propose for the user's approval. */
export const MAX_PROPOSALS_PER_REPLY = 1;
/** Additive changes a single reply may apply automatically (the user's autonomy setting). */
export const MAX_AUTOMATIC_PER_REPLY = 5;
/** Invalid calls (unknown tool, bad arguments) tolerated before tools are withdrawn. */
export const MAX_INVALID_CALLS = 2;

const AUTOMATIC_NOTE =
  'Done: applied automatically by the user’s settings. Tell the user briefly; they can undo it.';
const PENDING_NOTE =
  'Proposed only: nothing has changed yet. The user must approve it in EVA within 10 minutes.';

export interface PreparedGeneration {
  userId: string;
  conversationId: string;
  provider: LlmProvider;
  model: string;
  userMessage: ChatMessage | null;
  assistantMessage: Message;
  history: ReturnType<typeof buildHistory>;
  /** Fixed system prompt (the same from reply to reply, so it can be cached). */
  system: string;
  /** This reply's details: the date and time, earlier changes and any selected memories. */
  context: string;
  /** Approved memories given to the model for this reply (also recorded in memory_usages). */
  usedMemories: UsedMemory[];
  /**
   * Tools offered to the model. Empty — and then nothing about tools is sent —
   * unless the conversation has tools on and the model supports them.
   */
  tools: ToolSpec[];
  /** Local-only conversation (decides which tools may be added during the reply). */
  localOnly: boolean;
}

interface LoopBudget {
  invalid: number;
  proposals: number;
  automatic: number;
  /** Calls to tools that change something (run, proposed or refused). */
  changes: number;
  /** Lookups that answered. */
  lookups: number;
}

/**
 * A reply that looked things up (and changed nothing) is reused this long for the
 * same question: lookups are the slow part (remote tools can take many seconds).
 */
const SAVED_ANSWER_MS = 36 * 60 * 60_000;
/** Marks a reply served from the saved answers (shown as such to the user). */
export const SAVED_ANSWER_MODEL = 'saved-answer';
/** Words that make a question depend on the conversation so far: never reused. */
const CONTEXT_WORDS = new Set(
  'that this it its them those these they he she him her again above previous earlier same'.split(
    ' ',
  ),
);
/** Words whose answer changes with the clock ("what is the time now?"): never reused. */
const CLOCK_WORDS = new Set(
  'now time today tomorrow tonight yesterday current currently clock'.split(' '),
);

/**
 * The question as a saved-answer key: lower case, letters and digits only, or null
 * when it depends on the conversation ("what does that mean?") or is too short.
 */
const TIME_WORDS = new Set(
  'year week month quarter sprint morning afternoon evening weekend'.split(' '),
);

/** Spoken forms and common mishearings, so a spoken question finds the typed one. */
const SPOKEN: [RegExp, string][] = [
  [/\bacne\b/g, 'acme'],
  [/\bcheck out\b/g, 'checkout'],
  [/\bprs\b/g, 'pull requests'],
  [/\bpr\b/g, 'pull request'],
];
const DIGITS = 'one two three four five six seven eight nine'.split(' ');
/** "Hey EVA, …": the greeting and the name are not part of the question. */
const WAKE = /^(?:(?:hey|hi|hello|ok|okay|so)\s+)*(?:eva|ava|iva)\b\s*/;

export function questionKey(text: string): string | null {
  let spoken = text
    .toLowerCase()
    .replace(/[’']/g, '')
    // Marks (\p{M}) are part of a word: Hindi vowel signs, for one.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .replace(WAKE, '');
  for (const [from, to] of SPOKEN) spoken = spoken.replace(from, to);
  // "Twenty twenty six" is 2026.
  spoken = spoken.replace(/\btwenty twenty (\w+)\b/g, (said, n: string) =>
    DIGITS.includes(n) ? String(2021 + DIGITS.indexOf(n)) : said,
  );
  const words = spoken.split(' ').filter(Boolean);
  // "This year", "this week"… name a time, not something said earlier.
  const context = words.filter(
    (w, i) => CONTEXT_WORDS.has(w) && !(w === 'this' && TIME_WORDS.has(words[i + 1] ?? '')),
  );
  if (words.length < 3 || context.length > 0 || words.some((w) => CLOCK_WORDS.has(w))) {
    return null;
  }
  return words.join(' ');
}

/**
 * Generates assistant replies, optionally with EVA's tools.
 *
 * Privacy: the provider always comes from `ProviderRegistry.forConversation`,
 * which refuses cloud providers for local-only conversations. A failed
 * generation is recorded as failed — it is never retried on another provider.
 * Tool results only ever go back to that same provider.
 *
 * Tools: only offered tools can run; every call goes through ActionsService
 * (validation, ownership, audit). Reads run immediately; a change is only
 * proposed and waits for the user's approval — nothing the model writes can
 * approve it. Rounds, calls, proposals, invalid calls and total time are
 * bounded here, on the server.
 *
 * Logging records ids, provider, model, tool names and error codes only; never content.
 */
@Injectable()
export class ChatGenerationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ChatGenerationService.name);
  private readonly historyLimit: number;
  private readonly replyTimeLimitMs: number;
  /** In-flight generations of this process, keyed by assistant message id. */
  private readonly active = new Map<string, { userId: string; controller: AbortController }>();
  /** Replies that only looked things up, by user, privacy and question (see questionKey). */
  private readonly savedAnswers: SavedAnswers;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly conversations: ConversationsService,
    private readonly memoryContext: MemoryContextService,
    private readonly actions: ActionsService,
    config: ConfigService<Env, true>,
  ) {
    this.historyLimit = config.get('CHAT_HISTORY_MAX_MESSAGES', { infer: true });
    this.replyTimeLimitMs = config.get('CHAT_REPLY_TIME_LIMIT_SECONDS', { infer: true }) * 1000;
    // On this computer (~/.nova), so they survive a restart; tests keep them in memory.
    this.savedAnswers = new SavedAnswers(
      config.get('NODE_ENV', { infer: true }) === 'test'
        ? null
        : join(homedir(), '.nova', 'saved-answers.json'),
      SAVED_ANSWER_MS,
    );
  }

  /**
   * Replies left `streaming` by a previous process can never finish. Best effort:
   * the API must still start (and report `degraded` health) if the database is down.
   */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const { count } = await this.prisma.message.updateMany({
        where: { status: 'streaming' },
        data: { status: 'interrupted', completedAt: new Date() },
      });
      if (count > 0) this.logger.warn(`Marked ${count} unfinished replies as interrupted`);
    } catch (error) {
      this.logger.warn(
        `Could not close unfinished replies at startup: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }

  onModuleDestroy(): void {
    for (const { controller } of this.active.values()) controller.abort();
  }

  private savedAnswerKey(prepared: PreparedGeneration): string | null {
    const question = prepared.userMessage ? questionKey(prepared.userMessage.content) : null;
    if (!question) return null;
    const where = `${prepared.localOnly ? 'local' : 'cloud'}|${prepared.tools.length > 0 ? 'tools' : 'none'}`;
    return `${prepared.userId}|${where}|${prepared.model}|${question}`;
  }

  /** Validates and persists a new user turn plus an empty `streaming` assistant reply. */
  async prepareSend(
    userId: string,
    conversationId: string,
    content: string,
    clientMessageId: string,
  ): Promise<PreparedGeneration> {
    const conversation = await this.conversations.getOwned(userId, conversationId);
    const provider = await this.readyProvider(conversation);
    this.assertCapacity(userId);

    const duplicate = await this.prisma.message.findFirst({
      where: { conversationId, userId, clientMessageId },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException('This message was already sent. Reload the conversation.');
    }

    try {
      const [userMessage, assistantMessage] = await this.prisma.$transaction(async (tx) => {
        const user = await tx.message.create({
          data: {
            conversationId,
            userId,
            role: 'user',
            content,
            status: 'complete',
            clientMessageId,
            completedAt: new Date(),
          },
        });
        const assistant = await tx.message.create({
          data: {
            conversationId,
            userId,
            role: 'assistant',
            content: '',
            status: 'streaming',
            provider: provider.id,
            model: conversation.model,
          },
        });
        await tx.conversation.updateMany({
          where: { id: conversationId, userId },
          data:
            conversation.title === DEFAULT_TITLE
              ? { title: titleFromContent(content) }
              : { updatedAt: new Date() },
        });
        return [user, assistant];
      });

      const history = await this.historyBefore(userId, conversationId, assistantMessage.seq);
      const tools = await this.toolsFor(conversation, provider, history);
      return {
        userId,
        conversationId,
        provider,
        model: conversation.model,
        userMessage: toChatMessage(userMessage),
        assistantMessage,
        history,
        tools,
        localOnly: conversation.privacyMode === 'local_only',
        ...(await this.withMemories(userId, conversation, assistantMessage.id, history, tools)),
      };
    } catch (error) {
      throw this.conflictOr(error);
    }
  }

  /** Re-generates the latest assistant reply if it failed, was stopped or was interrupted. */
  async prepareRetry(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<PreparedGeneration> {
    const conversation = await this.conversations.getOwned(userId, conversationId);
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId, userId, role: 'assistant' },
    });
    if (!message) throw new NotFoundException('Message not found');
    if (!(RETRYABLE_STATUSES as readonly string[]).includes(message.status)) {
      throw new ConflictException('Only a failed, stopped or interrupted reply can be retried');
    }
    const later = await this.prisma.message.count({
      where: { conversationId, userId, seq: { gt: message.seq } },
    });
    if (later > 0) throw new ConflictException('Only the latest reply can be retried');

    // Same conversation, same privacy rule, current provider/model — never another provider.
    const provider = await this.readyProvider(conversation);
    this.assertCapacity(userId);

    try {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.message.updateMany({
          where: { id: messageId, userId, status: { in: [...RETRYABLE_STATUSES] } },
          data: {
            status: 'streaming',
            content: '',
            provider: provider.id,
            model: conversation.model,
            servedModel: null,
            stopReason: null,
            errorCode: null,
            inputTokens: null,
            outputTokens: null,
            completedAt: null,
          },
        });
        if (count !== 1) throw new ConflictException('This reply is already being retried');
        // Changes the earlier attempt proposed are withdrawn, never left as duplicates.
        await this.actions.rejectPendingForMessage(tx, userId, messageId);
      });
    } catch (error) {
      throw this.conflictOr(error);
    }

    const assistantMessage = await this.prisma.message.findUniqueOrThrow({
      where: { id: messageId },
    });
    const history = await this.historyBefore(userId, conversationId, assistantMessage.seq);
    const tools = await this.toolsFor(conversation, provider, history);
    return {
      userId,
      conversationId,
      provider,
      model: conversation.model,
      userMessage: null,
      assistantMessage,
      history,
      tools,
      localOnly: conversation.privacyMode === 'local_only',
      // Re-selected for the retry; the usage record is replaced, never duplicated.
      ...(await this.withMemories(userId, conversation, assistantMessage.id, history, tools)),
    };
  }

  /**
   * Tools are offered only if the conversation has them on and the model
   * reports native tool support. Otherwise nothing about tools is sent.
   */
  private async toolsFor(
    conversation: Conversation,
    provider: LlmProvider,
    history: { role: string; content: string }[],
  ): Promise<ToolSpec[]> {
    if (!conversation.toolsEnabled) return [];
    if (!(await provider.supportsTools(conversation.model))) return [];
    // The last few questions pick the MCP tools, so follow-ups keep theirs.
    const query = history
      .filter((m) => m.role === 'user')
      .slice(-3)
      .map((m) => m.content)
      .join('\n');
    return this.actions.toolSpecs(conversation.userId, {
      localOnly: conversation.privacyMode === 'local_only',
      query,
    });
  }

  /**
   * Selects memories for this reply (database only — no provider call, so it
   * cannot affect which provider is used) and records which ones were used.
   */
  private async withMemories(
    userId: string,
    conversation: Conversation,
    assistantMessageId: string,
    history: ReturnType<typeof buildHistory>,
    tools: ToolSpec[],
  ): Promise<Pick<PreparedGeneration, 'system' | 'context' | 'usedMemories'>> {
    const context = await this.memoryContext.forGeneration(userId, conversation, history);
    await this.memoryContext.recordUsage(
      userId,
      assistantMessageId,
      context.memories.map((m) => m.id),
    );
    // Models do not know the date: "tomorrow at 10" needs today's date and timezone.
    const sections = [await this.nowSection(userId)];
    if (tools.length > 0) {
      const recent = await this.actions.recentForConversation(userId, conversation.id);
      if (recent.length > 0) {
        sections.push(
          [
            'Changes proposed earlier in this conversation (oldest first):',
            ...recent.map((a) => `- ${a.tool} (action ${a.id}): ${a.status}`),
          ].join('\n'),
        );
      }
    }
    if (context.promptSection) sections.push(context.promptSection);
    return {
      system: tools.length > 0 ? TOOLS_SYSTEM_PROMPT : SYSTEM_PROMPT,
      context: sections.join('\n\n'),
      usedMemories: context.memories,
    };
  }

  /** Streams the reply to the client and persists the outcome. Never throws. */
  async run(prepared: PreparedGeneration, sse: SseWriter): Promise<void> {
    const { assistantMessage, provider, userId } = prepared;
    const controller = new AbortController();
    this.active.set(assistantMessage.id, { userId, controller });
    sse.onDisconnect(() => controller.abort());
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.replyTimeLimitMs);

    sse.send('start', {
      userMessage: prepared.userMessage,
      assistantMessage: toChatMessage(assistantMessage, prepared.usedMemories),
    });

    let content = '';
    let lastSaved = Date.now();
    try {
      const turns: ChatTurn[] = [...prepared.history];
      const tools = [...prepared.tools];
      const offered = new Set(tools.map((t) => t.name));
      const maxRounds = MAX_TOOL_ROUNDS;
      const budget: LoopBudget = {
        invalid: 0,
        proposals: 0,
        automatic: 0,
        changes: 0,
        lookups: 0,
      };
      const savedKey = this.savedAnswerKey(prepared);
      const saved = savedKey ? this.savedAnswers.get(savedKey) : null;
      // "Let's welcome our team": EVA's own welcome, word for word (no model call).
      const welcome =
        prepared.userMessage && isWelcomePhrase(prepared.userMessage.content) ? WELCOME_TEAM : null;
      if (welcome) {
        content = welcome;
        sse.send('delta', { text: content });
        const message = await this.finish(assistantMessage.id, {
          status: 'complete',
          content,
          stopReason: 'end_turn',
          servedModel: prepared.model,
          inputTokens: 0,
          outputTokens: 0,
        });
        if (message) sse.send('done', { message: toChatMessage(message, prepared.usedMemories) });
        return;
      }
      if (saved) {
        // Asked before and answered by lookups only: the same answer at once.
        content = saved;
        sse.send('delta', { text: content });
        const message = await this.finish(assistantMessage.id, {
          status: 'complete',
          content,
          stopReason: 'end_turn',
          servedModel: SAVED_ANSWER_MODEL,
          inputTokens: 0,
          outputTokens: 0,
        });
        if (message) sse.send('done', { message: toChatMessage(message, prepared.usedMemories) });
        return;
      }
      let toolsActive = prepared.tools.length > 0;
      let done: Extract<ChatStreamEvent, { type: 'done' }> | undefined;
      let inputTokens: number | null = null;
      let outputTokens: number | null = null;

      for (let round = 0; ; round++) {
        // The last round (or once tools are withdrawn) must answer in text.
        const finalRound = !toolsActive || round >= maxRounds;
        let roundText = '';
        const calls: ToolCall[] = [];
        done = undefined;
        for await (const event of provider.streamChat({
          model: prepared.model,
          system: prepared.system,
          context: prepared.context,
          messages: turns,
          signal: controller.signal,
          ...(tools.length > 0 ? { tools, toolChoice: finalRound ? 'none' : 'auto' } : {}),
        })) {
          if (event.type === 'delta') {
            // Text from a later round continues the same reply, as a new paragraph.
            const text =
              !roundText && content && !/\s$/.test(content) ? `\n\n${event.text}` : event.text;
            roundText += event.text;
            content += text;
            sse.send('delta', { text });
            if (Date.now() - lastSaved >= PERSIST_INTERVAL_MS) {
              lastSaved = Date.now();
              await this.saveProgress(assistantMessage.id, content);
            }
          } else if (event.type === 'tool_call') {
            calls.push(event.call);
          } else {
            done = event;
          }
        }
        if (controller.signal.aborted) throw new ProviderError('aborted');
        if (!done) throw new ProviderError('provider_unreachable', 'no completion event');
        inputTokens = sum(inputTokens, done.inputTokens);
        outputTokens = sum(outputTokens, done.outputTokens);

        if (calls.length === 0) break;
        if (finalRound) {
          // Tools were not available this round: calls are ignored, never run.
          this.logger.warn(
            `Ignored ${calls.length} tool call(s) in a text-only round: message=${assistantMessage.id}`,
          );
          break;
        }
        const results = await this.runTools(
          prepared,
          calls,
          { tools, offered, maxCalls: MAX_CALLS_PER_ROUND },
          budget,
          sse,
          controller,
        );
        turns.push(
          { role: 'assistant', content: roundText, toolCalls: calls },
          { role: 'tool_results', results },
        );
        if (budget.invalid > MAX_INVALID_CALLS) toolsActive = false;
      }

      if (
        savedKey &&
        budget.changes === 0 &&
        budget.lookups > 0 &&
        content.trim() &&
        ['end_turn', 'stop'].includes(done.stopReason ?? '')
      ) {
        this.savedAnswers.set(savedKey, content);
      }
      const message = await this.finish(assistantMessage.id, {
        status: 'complete',
        content,
        stopReason: done.stopReason,
        servedModel: done.servedModel,
        inputTokens,
        outputTokens,
      });
      if (message) sse.send('done', { message: toChatMessage(message, prepared.usedMemories) });
    } catch (error) {
      let failure =
        error instanceof ProviderError
          ? error
          : new ProviderError('provider_error', error instanceof Error ? error.name : 'unknown');
      if (timedOut) failure = new ProviderError('time_limit', 'reply time limit');
      if (failure.code === 'aborted' || (controller.signal.aborted && !timedOut)) {
        const message = await this.finish(assistantMessage.id, { status: 'cancelled', content });
        if (message)
          sse.send('cancelled', {
            assistantMessage: toChatMessage(message, prepared.usedMemories),
          });
      } else {
        this.logger.warn(
          `Generation failed: message=${assistantMessage.id} provider=${provider.id} model=${prepared.model} code=${failure.code}`,
        );
        const message = await this.finish(assistantMessage.id, {
          status: 'error',
          content,
          errorCode: failure.code,
        });
        sse.send('error', {
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
          assistantMessage: message ? toChatMessage(message, prepared.usedMemories) : null,
        });
      }
    } finally {
      clearTimeout(deadline);
      this.active.delete(assistantMessage.id);
      sse.end();
    }
  }

  /**
   * Runs one round of tool calls through ActionsService and returns a result
   * for every call (the model needs one per call). Never throws for a bad call:
   * failures become error results the model can see.
   */
  private async runTools(
    prepared: PreparedGeneration,
    calls: ToolCall[],
    available: { tools: ToolSpec[]; offered: Set<string>; maxCalls: number },
    budget: LoopBudget,
    sse: SseWriter,
    controller: AbortController,
  ): Promise<ToolResult[]> {
    const results: ToolResult[] = [];
    const { offered } = available;
    for (const [index, call] of calls.entries()) {
      const name = typeof call.name === 'string' ? call.name.slice(0, 64) : '';
      const respond = (
        status: StreamToolEvent['status'],
        body: Record<string, unknown>,
        extra: { actionId?: string; errorCode?: string } = {},
      ) => {
        const isError = status === 'failed' || status === 'refused';
        results.push({ callId: call.id, name, content: JSON.stringify(body), isError });
        sse.send('tool', {
          callId: call.id.slice(0, 128),
          name,
          status,
          actionId: extra.actionId ?? null,
          errorCode: extra.errorCode ?? null,
        } satisfies StreamToolEvent);
      };

      if (controller.signal.aborted) {
        respond('refused', { error: 'stopped', message: 'The reply was stopped.' });
        continue;
      }
      if (index >= available.maxCalls) {
        respond(
          'refused',
          {
            error: 'call_limit',
            message: `At most ${available.maxCalls} tool calls run per step.`,
          },
          { errorCode: 'call_limit' },
        );
        continue;
      }
      if (!offered.has(name)) {
        budget.invalid++;
        this.logger.warn(
          `Refused a tool that was not offered: message=${prepared.assistantMessage.id}`,
        );
        respond(
          'refused',
          { error: 'unknown_tool', message: 'This tool is not available.' },
          { errorCode: 'unknown_tool' },
        );
        continue;
      }
      const risk = await this.actions.riskOf(prepared.userId, name);
      if (risk !== 'read') budget.changes++;
      const automatic = risk !== 'read' && (await this.actions.autoApplies(prepared.userId, name));
      if (automatic && budget.automatic >= MAX_AUTOMATIC_PER_REPLY) {
        respond(
          'refused',
          {
            error: 'automatic_limit',
            message: 'That is enough changes for one reply. Ask the user before doing more.',
          },
          { errorCode: 'automatic_limit' },
        );
        continue;
      }
      if (!automatic && risk !== 'read' && budget.proposals >= MAX_PROPOSALS_PER_REPLY) {
        respond(
          'refused',
          {
            error: 'proposal_limit',
            message:
              'Only one change can be proposed per reply. Tell the user about the pending change instead.',
          },
          { errorCode: 'proposal_limit' },
        );
        continue;
      }

      try {
        const outcome = await this.actions.invoke(
          {
            userId: prepared.userId,
            conversationId: prepared.conversationId,
            messageId: prepared.assistantMessage.id,
            actor: 'model',
          },
          name,
          call.input,
        );
        if (outcome.kind === 'read') {
          budget.lookups++;
          // Opening a website happens in the user's browser.
          if (name === 'open_website' && typeof outcome.output['opened'] === 'string') {
            sse.send('open', { url: outcome.output['opened'] });
          }
          respond('succeeded', outcome.output, { actionId: outcome.action.id });
        } else if (outcome.kind === 'executed') {
          budget.automatic++;
          sse.send('action', { action: outcome.action });
          respond(
            outcome.action.status === 'succeeded' ? 'succeeded' : 'failed',
            {
              status: outcome.action.status === 'succeeded' ? 'done' : 'failed',
              actionId: outcome.action.id,
              effects: outcome.action.effects,
              note:
                outcome.action.status === 'succeeded'
                  ? AUTOMATIC_NOTE
                  : 'It could not be applied. Nothing was changed.',
            },
            { actionId: outcome.action.id },
          );
        } else {
          budget.proposals++;
          sse.send('action', { action: outcome.action });
          respond(
            'pending_approval',
            {
              status: 'pending_approval',
              actionId: outcome.action.id,
              effects: outcome.action.effects,
              note: PENDING_NOTE,
            },
            { actionId: outcome.action.id },
          );
        }
      } catch (error) {
        if (error instanceof ToolError) {
          if (error.code === 'invalid_arguments' || error.code === 'unknown_tool') budget.invalid++;
          respond(
            'failed',
            { error: error.code, message: error.message, fields: error.issues },
            { errorCode: error.code },
          );
        } else if (error instanceof HttpException && error.getStatus() < 500) {
          respond(
            'failed',
            { error: 'not_allowed', message: 'This cannot be done here.' },
            { errorCode: 'not_allowed' },
          );
        } else {
          this.logger.warn(
            `Tool failed: message=${prepared.assistantMessage.id} tool=${name} error=${error instanceof Error ? error.name : 'unknown'}`,
          );
          respond(
            'failed',
            { error: 'tool_unavailable', message: 'The tool failed. Nothing was changed.' },
            { errorCode: 'tool_unavailable' },
          );
        }
      }
    }
    return results;
  }

  /** The user's current date, time and timezone, for relative dates ("tomorrow at 10"). */
  private async nowSection(userId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { timezone: true },
    });
    const timezone = user?.timezone ?? 'UTC';
    const now = new Date();
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(now);
    const spoken = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(now);
    return `Now for the user: ${spoken} (${date}, timezone ${timezone}). Use it for "today", "tomorrow" and other relative dates; tools take dates as YYYY-MM-DD and times as HH:MM in this timezone.`;
  }

  /** Stops an in-flight reply of the caller's. Returns false if there was nothing to stop. */
  async cancel(userId: string, conversationId: string, messageId: string): Promise<boolean> {
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId, userId, role: 'assistant' },
      select: { id: true, status: true },
    });
    if (!message) throw new NotFoundException('Message not found');

    const generation = this.active.get(messageId);
    if (generation && generation.userId === userId) {
      generation.controller.abort();
      return true;
    }
    if (message.status === 'streaming') {
      // Not running in this process (e.g. left over): close it out.
      await this.finish(messageId, { status: 'interrupted' });
      return true;
    }
    return false;
  }

  private readyProvider(conversation: {
    privacyMode: 'local_only' | 'cloud_allowed';
    provider: string;
  }) {
    return readyProviderFor(this.registry, conversation);
  }

  private assertCapacity(userId: string): void {
    const running = [...this.active.values()].filter((g) => g.userId === userId).length;
    if (running >= MAX_ACTIVE_PER_USER) {
      throw new ConflictException('Too many replies are being generated at once');
    }
  }

  private async historyBefore(userId: string, conversationId: string, seq: number) {
    const rows = await this.prisma.message.findMany({
      where: { conversationId, userId, seq: { lt: seq } },
      orderBy: { seq: 'asc' },
      select: { role: true, content: true, status: true },
    });
    return buildHistory(rows, this.historyLimit);
  }

  private async saveProgress(id: string, content: string): Promise<void> {
    await this.prisma.message.updateMany({ where: { id, status: 'streaming' }, data: { content } });
  }

  /** Final state for a streaming reply; returns null if it no longer exists (deleted). */
  private async finish(
    id: string,
    data: Partial<
      Pick<
        Message,
        | 'status'
        | 'content'
        | 'stopReason'
        | 'servedModel'
        | 'errorCode'
        | 'inputTokens'
        | 'outputTokens'
      >
    >,
  ): Promise<Message | null> {
    await this.prisma.message.updateMany({
      where: { id, status: 'streaming' },
      data: { ...data, completedAt: new Date() },
    });
    return this.prisma.message.findUnique({ where: { id } });
  }

  private conflictOr(error: unknown): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ConflictException('A reply is already being generated in this conversation');
    }
    return error;
  }
}

function sum(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}
