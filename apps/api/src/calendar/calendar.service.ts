import { Clock } from '../common/clock.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CALENDAR_SOURCES_MAX,
  type CalendarEvent,
  type CalendarEventsResponse,
  type CalendarSource,
  type CreateCalendarSourceRequest,
} from '@nova/shared';
import type {
  CalendarEvent as EventRow,
  CalendarSource as SourceRow,
} from '../generated/prisma/client.js';
import type { Env } from '../config/env.schema.js';
import { PlanningContext } from '../planning/planning-context.js';
import { addDays, localToUtc } from '../planning/time.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InvalidCalendarError, parseCalendar } from './ics.js';
import { CalendarFetchError, fetchCalendarText, normaliseCalendarUrl } from './safe-fetch.js';

/** Occurrences are kept for this window around now (re-expanded on every sync). */
const PAST_DAYS = 30;
const FUTURE_DAYS = 180;
/** Longest range one events query may cover. */
const MAX_RANGE_DAYS = 62;
/** Most events returned by one query. */
const MAX_EVENTS = 200;
const DAY_MS = 86_400_000;

export const toCalendarSource = (row: SourceRow): CalendarSource => ({
  id: row.id,
  label: row.label,
  host: row.host,
  lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  lastError: row.lastError,
  eventCount: row.eventCount,
  createdAt: row.createdAt.toISOString(),
});

export const toCalendarEvent = (row: EventRow): CalendarEvent => ({
  id: row.id,
  sourceId: row.sourceId,
  title: row.title,
  location: row.location,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  allDay: row.allDay,
});

/**
 * Calendar subscriptions. The user pastes a calendar's secret iCal address;
 * EVA downloads it (public hosts only — see safe-fetch), expands its events
 * for a rolling window and stores the occurrences, so reading the calendar
 * (the home screen, the greeting, the model's calendar tool) never touches the
 * network. The address is never returned or logged; only its host is shown.
 */
@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);
  private readonly allowPrivate: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly context: PlanningContext,
    private readonly clock: Clock,
    config: ConfigService<Env, true>,
  ) {
    this.allowPrivate = config.get('CALENDAR_ALLOW_PRIVATE_HOSTS', { infer: true });
  }

  async sources(userId: string): Promise<CalendarSource[]> {
    const rows = await this.prisma.calendarSource.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toCalendarSource);
  }

  /** Subscribes to a calendar; it is downloaded first, so a bad address fails right away. */
  async add(userId: string, input: CreateCalendarSourceRequest): Promise<CalendarSource> {
    const count = await this.prisma.calendarSource.count({ where: { userId } });
    if (count >= CALENDAR_SOURCES_MAX) {
      throw new ConflictException(`You can subscribe to up to ${CALENDAR_SOURCES_MAX} calendars.`);
    }
    let url: URL;
    try {
      url = normaliseCalendarUrl(input.url, this.allowPrivate);
    } catch (error) {
      throw new BadRequestException(userMessage(error));
    }
    let occurrences;
    try {
      occurrences = await this.download(url.toString());
    } catch (error) {
      this.logger.warn(`Calendar add failed: code=${errorCode(error)}`);
      throw new BadRequestException(userMessage(error));
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const source = await tx.calendarSource.create({
        data: {
          userId,
          label: input.label.trim(),
          url: url.toString(),
          host: url.hostname,
          lastSyncedAt: new Date(),
          eventCount: occurrences.length,
        },
      });
      await tx.calendarEvent.createMany({
        data: occurrences.map((o) => ({ ...o, userId, sourceId: source.id })),
      });
      return source;
    });
    this.logger.log(`Calendar added: source=${row.id} events=${occurrences.length}`);
    return toCalendarSource(row);
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.calendarSource.deleteMany({ where: { id, userId } });
    if (count === 0) throw new NotFoundException('Calendar not found');
  }

  /** Syncs one calendar now; a failure is recorded on the calendar, not thrown. */
  async refresh(userId: string, id: string): Promise<CalendarSource> {
    const source = await this.prisma.calendarSource.findFirst({ where: { id, userId } });
    if (!source) throw new NotFoundException('Calendar not found');
    return toCalendarSource(await this.sync(source));
  }

  /** Background sync of every subscribed calendar, one at a time. */
  async syncAll(): Promise<number> {
    const sources = await this.prisma.calendarSource.findMany({ orderBy: { lastSyncedAt: 'asc' } });
    for (const source of sources) await this.sync(source);
    return sources.length;
  }

  /**
   * Events overlapping the user's local dates [from, to] (default: today), in
   * start order. All-day events are matched by date, timed events by instant.
   */
  async events(userId: string, from?: string, to?: string): Promise<CalendarEventsResponse> {
    const time = await this.context.forUser(userId);
    const start = from ?? time.today;
    let end = to ?? start;
    if (end < start) throw new BadRequestException('The end date is before the start date.');
    if (Date.parse(end) - Date.parse(start) > MAX_RANGE_DAYS * DAY_MS) {
      end = addDays(start, MAX_RANGE_DAYS);
    }
    const startUtc = localToUtc(start, '00:00', time.timezone);
    const endUtc = localToUtc(addDays(end, 1), '00:00', time.timezone);
    const startDate = new Date(`${start}T00:00:00Z`);
    const endDate = new Date(`${addDays(end, 1)}T00:00:00Z`);
    const rows = await this.prisma.calendarEvent.findMany({
      where: {
        userId,
        OR: [
          { allDay: false, startsAt: { lt: endUtc }, endsAt: { gt: startUtc } },
          { allDay: false, startsAt: { gte: startUtc, lt: endUtc } },
          { allDay: true, startsAt: { lt: endDate }, endsAt: { gt: startDate } },
        ],
      },
      orderBy: [{ startsAt: 'asc' }, { title: 'asc' }],
      take: MAX_EVENTS,
    });
    return { from: start, to: end, timezone: time.timezone, events: rows.map(toCalendarEvent) };
  }

  private async sync(source: SourceRow): Promise<SourceRow> {
    try {
      const occurrences = await this.download(source.url);
      const row = await this.prisma.$transaction(async (tx) => {
        await tx.calendarEvent.deleteMany({ where: { sourceId: source.id } });
        await tx.calendarEvent.createMany({
          data: occurrences.map((o) => ({ ...o, userId: source.userId, sourceId: source.id })),
        });
        return tx.calendarSource.update({
          where: { id: source.id },
          data: { lastSyncedAt: new Date(), lastError: null, eventCount: occurrences.length },
        });
      });
      this.logger.log(`Calendar synced: source=${source.id} events=${occurrences.length}`);
      return row;
    } catch (error) {
      this.logger.warn(`Calendar sync failed: source=${source.id} code=${errorCode(error)}`);
      // The source may have been removed meanwhile.
      const updated = await this.prisma.calendarSource.updateMany({
        where: { id: source.id },
        data: { lastError: userMessage(error).slice(0, 200) },
      });
      if (updated.count === 0) return source;
      return (await this.prisma.calendarSource.findUnique({ where: { id: source.id } })) ?? source;
    }
  }

  private async download(url: string) {
    const text = await fetchCalendarText(url, { allowPrivate: this.allowPrivate });
    // The injected clock, not Date.now(): tests pin time, and the window must follow it.
    const now = this.clock.now().getTime();
    return parseCalendar(
      text,
      new Date(now - PAST_DAYS * DAY_MS),
      new Date(now + FUTURE_DAYS * DAY_MS),
    );
  }
}

function userMessage(error: unknown): string {
  if (error instanceof CalendarFetchError || error instanceof InvalidCalendarError) {
    return error.message;
  }
  return 'The calendar could not be read.';
}

function errorCode(error: unknown): string {
  if (error instanceof CalendarFetchError) return error.code;
  if (error instanceof InvalidCalendarError) return 'not_calendar';
  return 'unknown';
}
