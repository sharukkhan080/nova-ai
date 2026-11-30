import { Injectable } from '@nestjs/common';
import type { ApplyChangesRequest, ApplyChangesResponse, Briefing, WeekPlan } from '@nova/shared';
import type { Db } from '../prisma/db.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PlanningContext, type UserTime } from './planning-context.js';
import { byDueThenPriority, toTaskSummary } from './planning.mappers.js';
import { occurrencesBetween } from './recurrence.js';
import { WITH_GOAL } from './tasks.service.js';
import { addDays, fromDbDate, localToUtc, toDbDate, todayIn, weekStartOf } from './time.js';
import { DAILY_CAPACITY, proposeWeekPlan } from './week-planner.js';

const DAY_MS = 24 * 60 * 60_000;

/**
 * Daily briefing and weekly plan built only from database records: every date,
 * count and status shown comes from a query here, never from a model.
 */
@Injectable()
export class BriefingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: PlanningContext,
  ) {}

  async briefing(userId: string): Promise<Briefing> {
    const time = await this.context.forUser(userId);
    const { today, now, timezone } = time;
    const in7 = addDays(today, 7);

    const [open, completedToday, activeGoals, goals] = await Promise.all([
      this.prisma.task.findMany({ where: { userId, status: { not: 'done' } }, include: WITH_GOAL }),
      this.prisma.task.count({
        where: {
          userId,
          status: 'done',
          completedAt: { gte: localToUtc(today, '00:00', timezone) },
        },
      }),
      this.prisma.goal.count({ where: { userId, status: 'active' } }),
      this.goalsWithProgress(userId, today),
    ]);
    const summaries = open.map(toTaskSummary).sort(byDueThenPriority);
    const overdue = summaries.filter((t) => t.dueDate !== null && t.dueDate < today);
    const dueToday = summaries.filter((t) => t.dueDate === today);
    const inProgress = summaries.filter((t) => t.status === 'in_progress');
    const upcoming = summaries.filter(
      (t) => t.dueDate !== null && t.dueDate > today && t.dueDate <= in7,
    );

    return {
      date: today,
      timezone,
      generatedAt: now.toISOString(),
      counts: {
        overdue: overdue.length,
        dueToday: dueToday.length,
        inProgress: inProgress.length,
        upcoming7Days: upcoming.length,
        completedToday,
        open: open.length,
        activeGoals,
      },
      overdue,
      dueToday,
      inProgress,
      upcoming,
      reminders: await this.reminderOccurrences(userId, now, new Date(now.getTime() + DAY_MS)),
      goals: goals.filter(
        (g) => g.overdue || (g.targetDate !== null && g.targetDate <= addDays(today, 14)),
      ),
    };
  }

  async week(userId: string, requestedStart?: string): Promise<WeekPlan> {
    const time = await this.context.forUser(userId);
    const { today, timezone } = time;
    const weekStart = weekStartOf(requestedStart ?? today);
    const weekEnd = addDays(weekStart, 6);

    const [inWeek, overdueRows, unscheduledRows, goalsDue] = await Promise.all([
      this.prisma.task.findMany({
        where: { userId, dueDate: { gte: toDbDate(weekStart), lte: toDbDate(weekEnd) } },
        include: WITH_GOAL,
      }),
      this.prisma.task.findMany({
        where: { userId, status: { not: 'done' }, dueDate: { lt: toDbDate(today) } },
        include: WITH_GOAL,
      }),
      this.prisma.task.findMany({
        where: { userId, status: { not: 'done' }, dueDate: null },
        include: WITH_GOAL,
        orderBy: { createdAt: 'asc' },
        take: 50,
      }),
      this.prisma.goal.findMany({
        where: {
          userId,
          status: 'active',
          targetDate: { gte: toDbDate(weekStart), lte: toDbDate(weekEnd) },
        },
        orderBy: { targetDate: 'asc' },
      }),
    ]);
    const reminders = await this.reminderOccurrences(
      userId,
      localToUtc(weekStart, '00:00', timezone),
      localToUtc(addDays(weekEnd, 1), '00:00', timezone),
    );
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map((date) => ({
      date,
      tasks: inWeek
        .filter((t) => fromDbDate(t.dueDate!) === date)
        .map(toTaskSummary)
        .sort(byDueThenPriority),
      reminders: reminders.filter((r) => this.localDate(r.at, time) === date),
    }));
    const overdue = overdueRows.map(toTaskSummary).sort(byDueThenPriority);
    const unscheduled = unscheduledRows.map(toTaskSummary);

    return {
      weekStart,
      weekEnd,
      today,
      timezone,
      days,
      overdue,
      unscheduled,
      goalsDue: goalsDue.map((g) => ({
        id: g.id,
        title: g.title,
        targetDate: fromDbDate(g.targetDate!),
      })),
      proposedChanges: proposeWeekPlan({
        today,
        weekStart,
        weekEnd,
        scheduled: inWeek.filter((t) => t.status !== 'done').map(toTaskSummary),
        overdue,
        unscheduled,
      }),
      dailyCapacity: DAILY_CAPACITY,
    };
  }

  /**
   * Applies due-date changes the user confirmed. Each change is skipped (and
   * reported) if the task is gone, already done, or no longer has the due date
   * the user saw when reviewing the proposal.
   */
  async apply(userId: string, input: ApplyChangesRequest): Promise<ApplyChangesResponse> {
    return this.prisma.$transaction((tx) => this.applyIn(tx, userId, input));
  }

  /** The apply logic on a caller's transaction (Prisma cannot nest interactive transactions). */
  async applyIn(tx: Db, userId: string, input: ApplyChangesRequest): Promise<ApplyChangesResponse> {
    const applied: string[] = [];
    const conflicts: { taskId: string; reason: string }[] = [];
    for (const change of input.changes) {
      const task = await tx.task.findFirst({ where: { id: change.taskId, userId } });
      if (!task) {
        conflicts.push({ taskId: change.taskId, reason: 'Task not found' });
        continue;
      }
      if (task.status === 'done') {
        conflicts.push({ taskId: task.id, reason: 'Task is already completed' });
        continue;
      }
      const current = task.dueDate ? fromDbDate(task.dueDate) : null;
      if (current !== change.expectedDueDate) {
        conflicts.push({ taskId: task.id, reason: 'Task changed since the plan was proposed' });
        continue;
      }
      await tx.task.updateMany({
        where: { id: task.id, userId },
        data: { dueDate: toDbDate(change.dueDate) },
      });
      applied.push(task.id);
    }
    return { applied, conflicts };
  }

  /** Occurrences of the user's active reminders in [from, to). */
  private async reminderOccurrences(userId: string, from: Date, to: Date) {
    const reminders = await this.prisma.reminder.findMany({
      where: { userId, status: 'active', nextDueAt: { not: null, lt: to } },
    });
    return reminders
      .flatMap((r) => {
        const rule = {
          recurrence: r.recurrence,
          anchorDate: fromDbDate(r.anchorDate),
          localTime: r.localTime,
          timezone: r.timezone,
        };
        // The next due time may be a snoozed one-off; later ones follow the rule.
        const next = r.nextDueAt!;
        const later =
          r.recurrence === 'none'
            ? []
            : occurrencesBetween(rule, new Date(next.getTime() + 1), to, 20);
        return [next, ...later]
          .filter((at) => at >= from && at < to)
          .map((at) => ({ id: r.id, title: r.title, at: at.toISOString() }));
      })
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  private localDate(iso: string, time: UserTime): string {
    return todayIn(time.timezone, new Date(iso));
  }

  private async goalsWithProgress(userId: string, today: string) {
    const goals = await this.prisma.goal.findMany({
      where: { userId, status: 'active' },
      orderBy: { targetDate: { sort: 'asc', nulls: 'last' } },
      take: 50,
    });
    const counts = await this.prisma.task.groupBy({
      by: ['goalId', 'status'],
      where: { userId, goalId: { in: goals.map((g) => g.id) } },
      _count: { _all: true },
    });
    return goals.map((g) => {
      const mine = counts.filter((c) => c.goalId === g.id);
      const targetDate = g.targetDate ? fromDbDate(g.targetDate) : null;
      return {
        id: g.id,
        title: g.title,
        targetDate,
        progress: {
          done: mine.filter((c) => c.status === 'done').reduce((n, c) => n + c._count._all, 0),
          total: mine.reduce((n, c) => n + c._count._all, 0),
        },
        overdue: targetDate !== null && targetDate < today,
      };
    });
  }
}
