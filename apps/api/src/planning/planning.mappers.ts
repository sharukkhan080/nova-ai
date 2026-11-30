import type { Goal, Reminder, Task, TaskSummary } from '@nova/shared';
import type {
  Goal as GoalRow,
  Reminder as ReminderRow,
  Task as TaskRow,
} from '../generated/prisma/client.js';
import { fromDbDate } from './time.js';

export type TaskWithGoal = TaskRow & { goal: { id: string; title: string } | null };

const date = (d: Date | null) => (d ? fromDbDate(d) : null);

export function toTask(t: TaskWithGoal, today: string): Task {
  const dueDate = date(t.dueDate);
  return {
    id: t.id,
    title: t.title,
    notes: t.notes,
    status: t.status,
    priority: t.priority,
    dueDate,
    goal: t.goal ? { id: t.goal.id, title: t.goal.title } : null,
    source: t.source,
    sourceConversationId: t.sourceConversationId,
    overdue: t.status !== 'done' && dueDate !== null && dueDate < today,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    completedAt: t.completedAt?.toISOString() ?? null,
  };
}

export function toTaskSummary(t: TaskWithGoal): TaskSummary {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    dueDate: date(t.dueDate),
    goalTitle: t.goal?.title ?? null,
  };
}

export function toGoal(g: GoalRow, progress: { done: number; total: number }, today: string): Goal {
  const targetDate = date(g.targetDate);
  return {
    id: g.id,
    title: g.title,
    description: g.description,
    status: g.status,
    priority: g.priority,
    targetDate,
    progress,
    overdue: g.status === 'active' && targetDate !== null && targetDate < today,
    createdAt: g.createdAt.toISOString(),
    updatedAt: g.updatedAt.toISOString(),
    completedAt: g.completedAt?.toISOString() ?? null,
  };
}

export function toReminder(r: ReminderRow): Reminder {
  return {
    id: r.id,
    title: r.title,
    notes: r.notes,
    status: r.status,
    recurrence: r.recurrence,
    date: fromDbDate(r.anchorDate),
    time: r.localTime,
    timezone: r.timezone,
    nextDueAt: r.nextDueAt?.toISOString() ?? null,
    lastFiredAt: r.lastFiredAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Sort order for open work: high priority first. */
export const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/** Orders by due date (undated last), then priority. */
export function byDueThenPriority(
  a: { dueDate: string | null; priority: keyof typeof PRIORITY_RANK },
  b: { dueDate: string | null; priority: keyof typeof PRIORITY_RANK },
): number {
  return (
    (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31') ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
  );
}
