import type { Priority, ProposedChange } from '@nova/shared';
import { PRIORITY_RANK } from './planning.mappers.js';
import { addDays, weekdayOf } from './time.js';

/** Most open tasks the planner will put on one day. */
export const DAILY_CAPACITY = 4;
/** Most changes proposed at once (keeps the review manageable). */
export const MAX_PROPOSALS = 15;

export interface PlannerTask {
  id: string;
  title: string;
  priority: Priority;
  dueDate: string | null;
}

/**
 * Deterministic weekly proposal: spread overdue work and undated high/medium
 * priority tasks over the remaining weekdays of the week, never exceeding
 * `capacity` open tasks per day (counting what is already scheduled). It only
 * proposes changes; nothing is applied without the user's confirmation.
 */
export function proposeWeekPlan(
  input: {
    today: string;
    weekStart: string;
    weekEnd: string;
    /** Open tasks already due within the week. */
    scheduled: PlannerTask[];
    overdue: PlannerTask[];
    unscheduled: PlannerTask[];
  },
  capacity = DAILY_CAPACITY,
): ProposedChange[] {
  const first = input.today > input.weekStart ? input.today : input.weekStart;
  if (first > input.weekEnd) return [];

  const remaining: string[] = [];
  for (let d = first; d <= input.weekEnd; d = addDays(d, 1)) remaining.push(d);
  const weekdays = remaining.filter((d) => weekdayOf(d) <= 5);
  const days = weekdays.length > 0 ? weekdays : remaining;

  const load = new Map(days.map((d) => [d, 0]));
  for (const task of input.scheduled) {
    if (task.dueDate && load.has(task.dueDate)) load.set(task.dueDate, load.get(task.dueDate)! + 1);
  }

  const byPriority = (a: PlannerTask, b: PlannerTask) =>
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    (a.dueDate ?? '').localeCompare(b.dueDate ?? '');
  const candidates: { task: PlannerTask; reason: string }[] = [
    ...[...input.overdue]
      .sort(byPriority)
      .map((task) => ({ task, reason: `Overdue since ${task.dueDate}` })),
    ...input.unscheduled
      .filter((t) => t.priority !== 'low')
      .sort(byPriority)
      .map((task) => ({
        task,
        reason: `${task.priority === 'high' ? 'High' : 'Medium'} priority, no due date`,
      })),
  ];

  const changes: ProposedChange[] = [];
  for (const { task, reason } of candidates) {
    if (changes.length >= MAX_PROPOSALS) break;
    const day = days.find((d) => load.get(d)! < capacity);
    if (!day) break;
    load.set(day, load.get(day)! + 1);
    changes.push({
      taskId: task.id,
      title: task.title,
      fromDueDate: task.dueDate,
      toDueDate: day,
      reason,
    });
  }
  return changes;
}
