import { localDateSchema, memoryCategorySchema, memoryContentSchema } from '@nova/shared';
import { z } from 'zod';
import type { CalendarService } from '../calendar/calendar.service.js';
import type { RecallService } from '../recall/recall.service.js';
import { MAX_APPROVED_MEMORIES } from '../memory/memories.service.js';
import {
  isSensitive,
  looksLikeInstruction,
  normalizeMemory,
  sanitizeLine,
} from '../memory/memory-text.js';
import { defineTool, type Tool, ToolError } from './tool.js';

const TEXT_LIMIT = 200;

/** A web address to open: http(s) only; a bare domain gets https://. Null otherwise. */
export function websiteUrl(raw: string): URL | null {
  const text = raw.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}
const clip = (text: string) =>
  text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text;

/**
 * Assistant tools beyond planning: reading the user's subscribed calendars and
 * proposing a memory. Like every tool, the user is always the session's user,
 * reads return bounded data, and a change (remember) only happens after the
 * user approves it.
 */
export function assistantTools(s: { calendar: CalendarService; recall: RecallService }): Tool[] {
  return [
    defineTool({
      name: 'get_calendar_events',
      version: 1,
      risk: 'read',
      description:
        'Events from the user’s subscribed calendars between two dates (YYYY-MM-DD, in the ' +
        'user’s timezone, inclusive; default: today; at most about two months).',
      input: z.strictObject({
        from: z.optional(localDateSchema),
        to: z.optional(localDateSchema),
      }),
      async run(ctx, input) {
        const r = await s.calendar.events(ctx.userId, input.from, input.to);
        return {
          from: r.from,
          to: r.to,
          timezone: r.timezone,
          total: r.events.length,
          events: r.events.slice(0, 50).map((e) => ({
            title: clip(e.title),
            location: e.location ? clip(e.location) : null,
            startsAt: e.startsAt,
            endsAt: e.endsAt,
            allDay: e.allDay,
          })),
          truncated: r.events.length > 50,
        };
      },
    }),
    defineTool({
      name: 'open_website',
      version: 1,
      risk: 'read',
      description:
        'Open a website for the user in a new browser tab (e.g. "open github.com"). Only http(s) ' +
        'addresses; give a full address or a domain.',
      input: z.strictObject({ url: z.string().trim().min(3).max(2048) }),
      run(_ctx, input) {
        const url = websiteUrl(input.url);
        if (!url) {
          throw new ToolError('invalid_arguments', 'Only http(s) web addresses can be opened', [
            'url',
          ]);
        }
        return Promise.resolve({ opened: url.toString(), host: url.host });
      },
    }),
    defineTool({
      name: 'search_history',
      version: 1,
      risk: 'read',
      description:
        'Search what the user said or noted before — past conversations, conversation summaries ' +
        'and memories — by meaning, not exact words. Use it when the user refers to something ' +
        'earlier ("that idea I had", "what did I say about the trip") or when past context helps.',
      input: z.strictObject({ query: z.string().trim().min(2).max(300) }),
      async run(ctx, input) {
        // A cloud conversation never receives local-only content.
        const hits = await s.recall.search(ctx.userId, input.query, { cloud: ctx.cloud });
        if (!hits) {
          throw new ToolError(
            'tool_unavailable',
            'Recall is not available right now (the local embedding model is not installed)',
          );
        }
        return {
          total: hits.length,
          results: hits.map((h) => ({
            kind: h.kind,
            text: clip(h.text),
            conversation: h.conversationTitle ? clip(h.conversationTitle) : null,
            date: h.createdAt.slice(0, 10),
            relevance: h.score,
          })),
        };
      },
    }),
    defineTool({
      name: 'remember',
      version: 1,
      risk: 'write',
      description:
        'Save a short fact about the user that they told you (e.g. "Prefers morning meetings", ' +
        '"Manager is Priya"), or an idea they are thinking about (category "idea"; similar ideas ' +
        'are grouped). Phrase it as a fact, not an instruction. ' +
        'Saved automatically when the user allows it (otherwise after approval); kept for local models only.',
      input: z.strictObject({
        content: memoryContentSchema,
        category: memoryCategorySchema,
      }),
      async resourceHash(db, ctx, input) {
        const content = sanitizeLine(input.content);
        if (looksLikeInstruction(content)) {
          throw new ToolError(
            'precondition_failed',
            'Memories must be facts about the user, not instructions',
          );
        }
        if (isSensitive(content)) {
          throw new ToolError(
            'precondition_failed',
            'EVA does not propose sensitive personal data; the user can add it on the Memory page',
          );
        }
        const existing = await db.memory.findFirst({
          where: {
            userId: ctx.userId,
            normalizedContent: normalizeMemory(content),
            status: { in: ['approved', 'pending'] },
          },
          select: { id: true },
        });
        if (existing) throw new ToolError('precondition_failed', 'Already remembered');
        const approved = await db.memory.count({
          where: { userId: ctx.userId, status: 'approved' },
        });
        if (approved >= MAX_APPROVED_MEMORIES) {
          throw new ToolError('precondition_failed', 'The memory limit has been reached');
        }
        return null;
      },
      effects: (_db, _ctx, input) =>
        Promise.resolve({ kind: 'remember', category: input.category, scope: 'local_only' }),
      async execute(db, ctx, input) {
        const content = sanitizeLine(input.content);
        // Where it was said, shown on the Memory page.
        const source = ctx.conversationId
          ? await db.conversation.findFirst({
              where: { id: ctx.conversationId, userId: ctx.userId },
              select: { id: true, title: true },
            })
          : null;
        const row = await db.memory.create({
          data: {
            sourceConversationId: source?.id ?? null,
            sourceTitle: source ? source.title.slice(0, 120) : null,
            userId: ctx.userId,
            content,
            normalizedContent: normalizeMemory(content),
            category: input.category,
            // Told in a conversation: kept for local models until the user widens it.
            scope: 'local_only',
            status: 'approved',
            source: 'suggestion',
            decidedAt: new Date(),
          },
        });
        return { memoryId: row.id };
      },
      autonomy: 'memories',
      async undo(db, ctx, result) {
        await db.memory.deleteMany({
          where: { id: String(result['memoryId']), userId: ctx.userId },
        });
      },
    }),
  ];
}
