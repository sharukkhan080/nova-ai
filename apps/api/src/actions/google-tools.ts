import { z } from 'zod';
import { addDays, localToUtc } from '../planning/time.js';
import {
  dayWindow,
  freeSlots,
  GoogleError,
  type GoogleService,
  localTime,
} from '../google/google.service.js';
import { defineTool, type Tool, ToolError } from './tool.js';

/** Google lookups and changes may wait on Google's API. */
export const GOOGLE_TOOL_TIMEOUT_MS = 20_000;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'yyyy-MM-dd');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:mm');

/** Google's own errors become tool errors the model can explain (never tokens or bodies). */
async function google<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GoogleError) throw new ToolError('precondition_failed', error.message);
    throw error;
  }
}

/**
 * EVA's Google tools (offered only when the user connected Google, and only in
 * cloud-allowed conversations — their content goes to Google). Lookups run at
 * once; creating an event and sending an email always wait for the user's
 * approval (no autonomy), and the approval card shows exactly what will be done.
 */
export function googleTools(g: GoogleService): Tool[] {
  return [
    defineTool({
      name: 'google_calendar_list_events',
      version: 1,
      risk: 'read',
      description:
        "List the user's Google Calendar events between two dates (inclusive, the user's timezone, at most 14 days).",
      input: z.strictObject({ from: date, to: date.optional() }),
      timeoutMs: GOOGLE_TOOL_TIMEOUT_MS,
      run: (ctx, input) =>
        google(async () => {
          const to = input.to && input.to >= input.from ? input.to : input.from;
          const last = to > addDays(input.from, 13) ? addDays(input.from, 13) : to;
          const events = await g.listEvents(
            ctx.userId,
            localToUtc(input.from, '00:00', ctx.time.timezone),
            localToUtc(addDays(last, 1), '00:00', ctx.time.timezone),
          );
          return { timezone: ctx.time.timezone, events };
        }),
    }),
    defineTool({
      name: 'google_calendar_find_free_time',
      version: 1,
      risk: 'read',
      description:
        "Find free slots of at least the given length in the user's Google Calendar on a day, within working hours (default 09:00–18:00, the user's timezone).",
      input: z.strictObject({
        date,
        durationMinutes: z.number().int().min(15).max(480),
        from: time.optional(),
        to: time.optional(),
      }),
      timeoutMs: GOOGLE_TOOL_TIMEOUT_MS,
      run: (ctx, input) =>
        google(async () => {
          const tz = ctx.time.timezone;
          const window = dayWindow(input.date, input.from ?? '09:00', input.to ?? '18:00', tz);
          const busy = await g.busy(ctx.userId, window.start, window.end);
          const slots = freeSlots(busy, window.start, window.end, input.durationMinutes);
          return {
            date: input.date,
            timezone: tz,
            free: slots.map((s) => ({ start: localTime(s.start, tz), end: localTime(s.end, tz) })),
          };
        }),
    }),
    defineTool({
      name: 'google_calendar_create_event',
      version: 1,
      risk: 'write',
      description:
        "Create an event in the user's Google Calendar (the user's timezone); attendees get an invitation. Needs the user's approval.",
      input: z
        .strictObject({
          summary: z.string().trim().min(1).max(200),
          date,
          start: time,
          end: time,
          attendees: z.array(z.email()).max(20).optional(),
          description: z.string().max(2000).optional(),
        })
        .refine((v) => v.end > v.start, { message: 'end must be after start', path: ['end'] }),
      timeoutMs: GOOGLE_TOOL_TIMEOUT_MS,
      resourceHash: () => Promise.resolve(null),
      effects: () =>
        Promise.resolve({ kind: 'mcp', server: 'Google Calendar', tool: 'createEvent' }),
      execute: (_db, ctx, input) =>
        google(async () => {
          const created = await g.createEvent(ctx.userId, {
            ...input,
            attendees: input.attendees ?? [],
            timezone: ctx.time.timezone,
          });
          return { done: true, eventId: created.id, link: created.link };
        }),
    }),
    defineTool({
      name: 'gmail_send_email',
      version: 1,
      risk: 'write',
      description:
        "Send a plain-text email from the user's Gmail. Needs the user's approval; write the full message (no placeholders).",
      input: z.strictObject({
        to: z.array(z.email()).min(1).max(20),
        subject: z.string().trim().min(1).max(200),
        body: z.string().trim().min(1).max(10_000),
      }),
      timeoutMs: GOOGLE_TOOL_TIMEOUT_MS,
      resourceHash: () => Promise.resolve(null),
      effects: () => Promise.resolve({ kind: 'mcp', server: 'Gmail', tool: 'sendEmail' }),
      execute: (_db, ctx, input) =>
        google(async () => {
          const sent = await g.sendEmail(ctx.userId, input);
          return { done: true, messageId: sent.id };
        }),
    }),
  ];
}

export const GOOGLE_TOOL_NAMES = new Set([
  'google_calendar_list_events',
  'google_calendar_find_free_time',
  'google_calendar_create_event',
  'gmail_send_email',
]);
