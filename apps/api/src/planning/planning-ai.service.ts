import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  PlanningAssistRequest,
  PlanningAssistResponse,
  TaskSummary,
  TaskSuggestionsResponse,
} from '@nova/shared';
import { type LlmProvider, ProviderError } from '../ai/llm-provider.js';
import { readyProviderFor } from '../ai/provider-access.js';
import { ProviderRegistry } from '../ai/provider-registry.js';
import { MemoryContextService } from '../memory/memory-context.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BriefingService } from './briefing.service.js';
import { PlanningContext } from './planning-context.js';
import {
  MalformedPlanningOutputError,
  parseAssistReply,
  parseTaskSuggestions,
  PLANNING_ASSIST_PROMPT,
  type RefTask,
  TASK_SUGGESTION_PROMPT,
} from './planning-ai.js';
import { addDays } from './time.js';

// Local models on a CPU can take a few minutes for a full week.
const TIMEOUT_MS = 180_000;

/**
 * Optional AI help for planning. The model only sees facts computed from the
 * database and can only return a summary and *proposed* changes / tasks; nothing
 * is applied or created here — the user confirms each change in the UI.
 * The provider is the one the user picked (or the conversation's), through the
 * same privacy rules as chat; there is never a fallback provider.
 */
@Injectable()
export class PlanningAiService {
  private readonly logger = new Logger(PlanningAiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: ProviderRegistry,
    private readonly briefing: BriefingService,
    private readonly context: PlanningContext,
    private readonly memory: MemoryContextService,
  ) {}

  async assist(userId: string, request: PlanningAssistRequest): Promise<PlanningAssistResponse> {
    const provider = this.registry.find(request.provider);
    if (!provider) throw new BadRequestException('Unknown provider');
    if (!provider.acceptsModel(request.model)) {
      throw new BadRequestException('This model is not offered by the selected provider');
    }
    const status = await provider.status();
    if (status.state !== 'available') throw new ServiceUnavailableException(status.reason);

    const { today } = await this.context.forUser(userId);
    const refs = new Map<string, RefTask>();
    const ref = (t: TaskSummary) => {
      for (const [key, value] of refs) if (value.id === t.id) return key;
      const key = `T${refs.size + 1}`;
      refs.set(key, { id: t.id, title: t.title, dueDate: t.dueDate, open: t.status !== 'done' });
      return key;
    };
    const task = (t: TaskSummary) => ({
      ref: ref(t),
      title: t.title,
      status: t.status,
      priority: t.priority,
      due: t.dueDate,
    });

    let facts: unknown;
    let latest = today;
    if (request.kind === 'briefing') {
      const b = await this.briefing.briefing(userId);
      facts = {
        date: b.date,
        timezone: b.timezone,
        counts: b.counts,
        overdue: b.overdue.map(task),
        dueToday: b.dueToday.map(task),
        inProgress: b.inProgress.map(task),
        upcoming: b.upcoming.map(task),
        reminders: b.reminders.map((r) => ({ title: r.title, at: r.at })),
        goals: b.goals,
      };
    } else {
      const w = await this.briefing.week(userId, request.date);
      latest = addDays(w.weekEnd, 7);
      facts = {
        weekStart: w.weekStart,
        weekEnd: w.weekEnd,
        today: w.today,
        dailyCapacity: w.dailyCapacity,
        days: w.days.map((d) => ({
          date: d.date,
          tasks: d.tasks.map(task),
          reminders: d.reminders.map((r) => r.title),
        })),
        overdue: w.overdue.map(task),
        unscheduled: w.unscheduled.map(task),
        goalsDue: w.goalsDue.map((g) => ({ title: g.title, targetDate: g.targetDate })),
      };
    }

    const memory = await this.memory.forPlanning(
      userId,
      provider.locality,
      [...refs.values()].map((r) => r.title).join(' '),
      request.allowLocalOnlyMemories === true,
    );
    const system = memory.promptSection
      ? `${PLANNING_ASSIST_PROMPT}\n\n${memory.promptSection}`
      : PLANNING_ASSIST_PROMPT;
    const ask =
      request.kind === 'week'
        ? 'Summarise this week and propose a manageable plan (due-date changes) for it.'
        : "Summarise today's priorities.";
    const reply = await this.complete(
      provider,
      request.model,
      system,
      `${ask}\n<facts>\n${JSON.stringify(facts)}\n</facts>`,
    );

    try {
      const parsed = parseAssistReply(reply, {
        refs,
        today,
        latest,
        allowChanges: request.kind === 'week',
      });
      this.logger.log(
        `Planning assist: kind=${request.kind} provider=${provider.id} changes=${parsed.changes.length} ` +
          `memories=${memory.memories.length} withheld=${memory.withheldLocalOnly}`,
      );
      return {
        summary: parsed.summary,
        proposedChanges: parsed.changes,
        usedMemories: memory.memories,
        withheldLocalOnlyMemories: memory.withheldLocalOnly,
        provider: provider.id,
        model: request.model,
      };
    } catch (error) {
      throw this.malformed(error, provider);
    }
  }

  /** Task suggestions from one of the caller's conversations. Not saved — the user confirms. */
  async suggestTasks(userId: string, conversationId: string): Promise<TaskSuggestionsResponse> {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    const transcript = (
      await this.prisma.message.findMany({
        where: { conversationId, userId, status: 'complete' },
        orderBy: { seq: 'desc' },
        take: 20,
        select: { role: true, content: true },
      })
    ).reverse();
    if (!transcript.some((m) => m.role === 'user')) {
      throw new BadRequestException('There is nothing in this conversation to plan from yet.');
    }
    // Same privacy rule as the conversation's replies: local-only stays local.
    const provider = await readyProviderFor(this.registry, conversation);

    const { today } = await this.context.forUser(userId);
    const [goals, openTasks] = await Promise.all([
      this.prisma.goal.findMany({
        where: { userId, status: 'active' },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      this.prisma.task.findMany({
        where: { userId, status: { not: 'done' } },
        select: { title: true },
        take: 500,
      }),
    ]);
    const goalRefs = new Map(goals.map((g, i) => [`G${i + 1}`, g.id]));
    const asData = (s: string) => s.replace(/</g, '‹').replace(/>/g, '›').slice(0, 2000);
    const input = [
      `Today: ${today}`,
      '<goals>',
      ...(goals.length ? goals.map((g, i) => `G${i + 1}: ${asData(g.title)}`) : ['(none)']),
      '</goals>',
      '<transcript>',
      ...transcript.map((m) => `${m.role === 'user' ? 'User' : 'EVA'}: ${asData(m.content)}`),
      '</transcript>',
    ].join('\n');

    const reply = await this.complete(provider, conversation.model, TASK_SUGGESTION_PROMPT, input);
    try {
      const result = parseTaskSuggestions(reply, {
        goalRefs,
        today,
        existingTitles: openTasks.map((t) => t.title),
      });
      this.logger.log(
        `Task suggestions: conversation=${conversation.id} provider=${provider.id} ` +
          `suggested=${result.suggestions.length} skipped=${result.skipped}`,
      );
      return result;
    } catch (error) {
      throw this.malformed(error, provider);
    }
  }

  private malformed(error: unknown, provider: LlmProvider): unknown {
    if (error instanceof MalformedPlanningOutputError) {
      this.logger.warn(`Unreadable planning output from ${provider.id}: ${error.message}`);
      return new BadGatewayException('The model did not answer in the expected format. Try again.');
    }
    return error;
  }

  private async complete(
    provider: LlmProvider,
    model: string,
    system: string,
    input: string,
  ): Promise<string> {
    let text = '';
    try {
      for await (const event of provider.streamChat({
        model,
        system,
        messages: [{ role: 'user', content: input }],
        json: true,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })) {
        if (event.type === 'delta') text += event.text;
      }
    } catch (error) {
      const failure = error instanceof ProviderError ? error : new ProviderError('provider_error');
      this.logger.warn(`Planning request failed: provider=${provider.id} code=${failure.code}`);
      if (failure.code === 'provider_disabled' || failure.code === 'provider_unreachable') {
        throw new ServiceUnavailableException(failure.message);
      }
      throw new BadGatewayException(failure.message);
    }
    return text;
  }
}
