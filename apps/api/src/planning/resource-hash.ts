import { hashOf } from '../common/canonical-json.js';
import type { Reminder as ReminderRow, Task as TaskRow } from '../generated/prisma/client.js';
import { fromDbDate } from './time.js';

/**
 * Fingerprints of the user-visible state of a record. An action snapshots the
 * hash when it is proposed and compares it again just before executing, so a
 * record that changed in between is never acted on. This deliberately does not
 * rely on `updatedAt` semantics.
 */

export function taskStateHash(task: TaskRow): string {
  return hashOf({
    kind: 'task',
    id: task.id,
    status: task.status,
    title: task.title,
    notes: task.notes,
    priority: task.priority,
    dueDate: task.dueDate ? fromDbDate(task.dueDate) : null,
    goalId: task.goalId,
  });
}

export function reminderStateHash(reminder: ReminderRow): string {
  return hashOf({
    kind: 'reminder',
    id: reminder.id,
    status: reminder.status,
    title: reminder.title,
    notes: reminder.notes,
    recurrence: reminder.recurrence,
    anchorDate: fromDbDate(reminder.anchorDate),
    localTime: reminder.localTime,
    timezone: reminder.timezone,
    nextDueAt: reminder.nextDueAt?.toISOString() ?? null,
  });
}

/** Combined fingerprint of several tasks (order-independent). */
export function tasksStateHash(tasks: TaskRow[]): string {
  return hashOf(tasks.map(taskStateHash).sort());
}
