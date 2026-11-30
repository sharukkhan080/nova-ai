import * as z from 'zod/mini';
import { localDateSchema } from './planning.js';

/** Most calendars one user can subscribe to. */
export const CALENDAR_SOURCES_MAX = 5;

/**
 * A subscribed calendar as the API shows it. The iCal address itself is a
 * secret and is never returned — only its host.
 */
export const calendarSourceSchema = z.object({
  id: z.uuid(),
  label: z.string(),
  host: z.string(),
  lastSyncedAt: z.nullable(z.iso.datetime()),
  /** Why the last sync failed (user-safe text), or null. */
  lastError: z.nullable(z.string()),
  eventCount: z.number(),
  createdAt: z.iso.datetime(),
});

export const calendarSourceListSchema = z.object({ sources: z.array(calendarSourceSchema) });

export const createCalendarSourceRequestSchema = z.strictObject({
  label: z.string().check(z.trim(), z.minLength(1), z.maxLength(80)),
  /** The calendar's secret iCal address (https:// or webcal://). */
  url: z.string().check(z.trim(), z.minLength(1), z.maxLength(2048)),
});

export const calendarEventSchema = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  title: z.string(),
  location: z.nullable(z.string()),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  /** All-day: the dates are the calendar dates (UTC midnights); show no time. */
  allDay: z.boolean(),
});

/** `from`/`to` are dates in the user's timezone, inclusive; default: today. */
export const calendarEventsQuerySchema = z.strictObject({
  from: z.optional(localDateSchema),
  to: z.optional(localDateSchema),
});

export const calendarEventsResponseSchema = z.object({
  from: localDateSchema,
  to: localDateSchema,
  timezone: z.string(),
  events: z.array(calendarEventSchema),
});

export type CalendarSource = z.infer<typeof calendarSourceSchema>;
export type CalendarSourceList = z.infer<typeof calendarSourceListSchema>;
export type CreateCalendarSourceRequest = z.input<typeof createCalendarSourceRequestSchema>;
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
export type CalendarEventsQuery = z.input<typeof calendarEventsQuerySchema>;
export type CalendarEventsResponse = z.infer<typeof calendarEventsResponseSchema>;
