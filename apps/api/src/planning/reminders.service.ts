import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  CreateReminderRequest,
  Reminder,
  SnoozeReminderRequest,
  UpdateReminderRequest,
} from '@nova/shared';
import type { Reminder as ReminderRow, ReminderStatus } from '../generated/prisma/client.js';
import type { Db } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PlanningContext, type UserTime } from './planning-context.js';
import { toReminder } from './planning.mappers.js';
import { nextOccurrence, type ReminderRule } from './recurrence.js';
import { fromDbDate, localToUtc, toDbDate } from './time.js';

/** A one-off reminder may be set up to this far in the past (it then fires right away). */
const PAST_TOLERANCE_MS = 60_000;

/**
 * The caller's reminders. Times are entered as local date + wall-clock time in
 * the user's timezone; the next occurrence (UTC) is computed here and picked up
 * by the scheduler.
 */
@Injectable()
export class RemindersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: PlanningContext,
  ) {}

  async list(userId: string, status?: ReminderStatus): Promise<Reminder[]> {
    const rows = await this.prisma.reminder.findMany({
      where: { userId, ...(status ? { status } : {}) },
      orderBy: [
        { status: 'asc' },
        { nextDueAt: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'desc' },
      ],
      take: 500,
    });
    return rows.map(toReminder);
  }

  async get(userId: string, id: string): Promise<Reminder> {
    return toReminder(await this.owned(userId, id));
  }

  async create(userId: string, input: CreateReminderRequest): Promise<Reminder> {
    const time = await this.context.forUser(userId);
    return toReminder(await this.createIn(this.prisma, userId, input, time));
  }

  /** Creates a reminder with `db` (client or transaction); returns the stored row. */
  async createIn(
    db: Db,
    userId: string,
    input: CreateReminderRequest,
    { timezone, now }: UserTime,
  ): Promise<ReminderRow> {
    const rule: ReminderRule = {
      recurrence: input.recurrence ?? 'none',
      anchorDate: input.date,
      localTime: input.time,
      timezone,
    };
    return db.reminder.create({
      data: {
        userId,
        title: input.title,
        notes: input.notes ?? '',
        recurrence: rule.recurrence,
        anchorDate: toDbDate(rule.anchorDate),
        localTime: rule.localTime,
        timezone,
        nextDueAt: this.firstDue(rule, now),
      },
    });
  }

  /** Edits the reminder; the schedule is recomputed in the user's current timezone. */
  async update(userId: string, id: string, input: UpdateReminderRequest): Promise<Reminder> {
    const time = await this.context.forUser(userId);
    return toReminder(await this.updateIn(this.prisma, userId, id, input, time));
  }

  /** Updates one of the user's reminders with `db` (client or transaction); returns the stored row. */
  async updateIn(
    db: Db,
    userId: string,
    id: string,
    input: UpdateReminderRequest,
    { timezone, now }: UserTime,
  ): Promise<ReminderRow> {
    const current = await this.owned(userId, id, db);
    const rule: ReminderRule = {
      recurrence: input.recurrence ?? current.recurrence,
      anchorDate: input.date ?? fromDbDate(current.anchorDate),
      localTime: input.time ?? current.localTime,
      timezone,
    };
    const scheduleChanged =
      input.date !== undefined || input.time !== undefined || input.recurrence !== undefined;
    await db.reminder.updateMany({
      where: { id, userId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        recurrence: rule.recurrence,
        anchorDate: toDbDate(rule.anchorDate),
        localTime: rule.localTime,
        timezone,
        ...(scheduleChanged && current.status === 'active'
          ? { nextDueAt: this.firstDue(rule, now) }
          : {}),
      },
    });
    return this.owned(userId, id, db);
  }

  /** Postpones the next occurrence (the regular schedule resumes after it). */
  async snooze(userId: string, id: string, input: SnoozeReminderRequest): Promise<Reminder> {
    const { now } = await this.context.forUser(userId);
    return toReminder(await this.snoozeIn(this.prisma, userId, id, input, now));
  }

  /** Snoozes one of the user's reminders with `db` (client or transaction); returns the stored row. */
  async snoozeIn(
    db: Db,
    userId: string,
    id: string,
    input: SnoozeReminderRequest,
    now: Date,
  ): Promise<ReminderRow> {
    const current = await this.owned(userId, id, db);
    if (current.status !== 'active')
      throw new ConflictException('Only an active reminder can be snoozed');
    const until =
      'minutes' in input
        ? new Date(now.getTime() + input.minutes * 60_000)
        : localToUtc(input.date, input.time, current.timezone);
    if (until <= now) throw new BadRequestException('Choose a time in the future');
    await db.reminder.updateMany({ where: { id, userId }, data: { nextDueAt: until } });
    return this.owned(userId, id, db);
  }

  complete(userId: string, id: string): Promise<Reminder> {
    return this.finish(userId, id, 'completed');
  }

  cancel(userId: string, id: string): Promise<Reminder> {
    return this.finish(userId, id, 'cancelled');
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.reminder.deleteMany({ where: { id, userId } });
    if (count !== 1) throw new NotFoundException('Reminder not found');
  }

  private async finish(userId: string, id: string, status: 'completed' | 'cancelled') {
    const { count } = await this.prisma.reminder.updateMany({
      where: { id, userId, status: 'active' },
      data: { status, nextDueAt: null },
    });
    if (count !== 1) {
      await this.owned(userId, id);
      throw new ConflictException('This reminder is no longer active');
    }
    return this.get(userId, id);
  }

  private firstDue(rule: ReminderRule, now: Date): Date {
    const due = nextOccurrence(rule, new Date(now.getTime() - PAST_TOLERANCE_MS));
    if (!due) throw new BadRequestException('That time has already passed');
    return due;
  }

  private async owned(userId: string, id: string, db: Db = this.prisma): Promise<ReminderRow> {
    const row = await db.reminder.findFirst({ where: { id, userId } });
    if (!row) throw new NotFoundException('Reminder not found');
    return row;
  }
}
