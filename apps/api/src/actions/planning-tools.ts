import {
  createReminderRequestSchema,
  createTaskRequestSchema,
  goalStatusSchema,
  localDateSchema,
  localTimeSchema,
  PLANNING_NOTES_MAX,
  PLANNING_TITLE_MAX,
  prioritySchema,
  recurrenceSchema,
  reminderStatusSchema,
  taskViewSchema,
} from '@nova/shared';
import { z } from 'zod';
import type { Reminder as ReminderRow, Task as TaskRow } from '../generated/prisma/client.js';
import type { BriefingService } from '../planning/briefing.service.js';
import type { GoalsService } from '../planning/goals.service.js';
import type { RemindersService } from '../planning/reminders.service.js';
import { reminderStateHash, tasksStateHash, taskStateHash } from '../planning/resource-hash.js';
import type { TasksService } from '../planning/tasks.service.js';
import { fromDbDate, localToUtc } from '../planning/time.js';
import type { Db } from '../prisma/db.js';
import { defineTool, type Tool, ToolError } from './tool.js';

/** Longest text field returned to a model. */
const TEXT_LIMIT = 200;
/** Most items in any list returned to a model. */
const LIST_LIMIT = 50;

const clip = (text: string) =>
  text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1)}…` : text;
const uuid = z.uuid();
const title = z
  .string()
  .trim()
  .min(1)
  .max(PLANNING_TITLE_MAX)
  .refine((v) => !/[\r\n]/.test(v), 'Title must be a single line');
const notes = z.string().trim().max(PLANNING_NOTES_MAX);

export interface PlanningServices {
  tasks: TasksService;
  goals: GoalsService;
  reminders: RemindersService;
  briefing: BriefingService;
}

/** The user's tasks by id, optionally row-locked; any id they do not own is "not found". */
async function ownedTasks(
  db: Db,
  userId: string,
  ids: string[],
  lock: boolean,
): Promise<TaskRow[]> {
  const unique = [...new Set(ids)];
  if (lock) {
    await db.$queryRaw`SELECT "id" FROM "tasks" WHERE "user_id" = ${userId}::uuid AND "id" = ANY(${unique}::uuid[]) FOR UPDATE`;
  }
  const rows = await db.task.findMany({ where: { userId, id: { in: unique } } });
  if (rows.length !== unique.length) throw new ToolError('not_found', 'Task not found');
  return rows;
}

async function ownedReminder(
  db: Db,
  userId: string,
  id: string,
  lock: boolean,
): Promise<ReminderRow> {
  if (lock) {
    await db.$queryRaw`SELECT "id" FROM "reminders" WHERE "user_id" = ${userId}::uuid AND "id" = ${id}::uuid FOR UPDATE`;
  }
  const row = await db.reminder.findFirst({ where: { id, userId } });
  if (!row) throw new ToolError('not_found', 'Reminder not found');
  return row;
}

async function assertGoalOwned(
  db: Db,
  userId: string,
  goalId: string | null | undefined,
): Promise<void> {
  if (goalId && !(await db.goal.count({ where: { id: goalId, userId } }))) {
    throw new ToolError('not_found', 'Goal not found');
  }
}

const date = (d: Date | null) => (d ? fromDbDate(d) : null);
const fieldsOf = (input: object, skip: string[] = []) =>
  Object.keys(input)
    .filter((k) => !skip.includes(k))
    .sort();

/** The initial first-party tools: the user's own planning data only. */
export function planningTools(s: PlanningServices): Tool[] {
  return [
    // --- Read tools (run immediately once authorised) -------------------------------
    defineTool({
      name: 'list_tasks',
      version: 1,
      risk: 'read',
      description: 'List the user’s tasks: today, upcoming, overdue, open, completed or all.',
      input: z.strictObject({
        view: z.optional(taskViewSchema),
        goalId: uuid.optional(),
        limit: z.number().int().min(1).max(LIST_LIMIT).optional(),
      }),
      async run(ctx, input) {
        const tasks = await s.tasks.list(ctx.userId, {
          view: input.view ?? 'open',
          goalId: input.goalId,
        });
        const limit = input.limit ?? 20;
        return {
          total: tasks.length,
          truncated: tasks.length > limit,
          tasks: tasks.slice(0, limit).map((t) => ({
            id: t.id,
            title: clip(t.title),
            status: t.status,
            priority: t.priority,
            dueDate: t.dueDate,
            goalId: t.goal?.id ?? null,
            overdue: t.overdue,
          })),
        };
      },
    }),
    defineTool({
      name: 'get_task',
      version: 1,
      risk: 'read',
      description: 'Get one of the user’s tasks by id.',
      input: z.strictObject({ taskId: uuid }),
      async run(ctx, input) {
        const t = await s.tasks.get(ctx.userId, input.taskId).catch(() => {
          throw new ToolError('not_found', 'Task not found');
        });
        return {
          task: {
            id: t.id,
            title: clip(t.title),
            notes: clip(t.notes),
            status: t.status,
            priority: t.priority,
            dueDate: t.dueDate,
            goal: t.goal ? { id: t.goal.id, title: clip(t.goal.title) } : null,
            overdue: t.overdue,
          },
        };
      },
    }),
    defineTool({
      name: 'list_goals',
      version: 1,
      risk: 'read',
      description: 'List the user’s goals with progress counted from their tasks.',
      input: z.strictObject({ status: z.optional(goalStatusSchema) }),
      async run(ctx, input) {
        const goals = await s.goals.list(ctx.userId, input.status);
        return {
          total: goals.length,
          truncated: goals.length > LIST_LIMIT,
          goals: goals.slice(0, LIST_LIMIT).map((g) => ({
            id: g.id,
            title: clip(g.title),
            status: g.status,
            priority: g.priority,
            targetDate: g.targetDate,
            progress: g.progress,
            overdue: g.overdue,
          })),
        };
      },
    }),
    defineTool({
      name: 'get_goal',
      version: 1,
      risk: 'read',
      description: 'Get one of the user’s goals and its tasks.',
      input: z.strictObject({ goalId: uuid }),
      async run(ctx, input) {
        const g = await s.goals.get(ctx.userId, input.goalId).catch(() => {
          throw new ToolError('not_found', 'Goal not found');
        });
        const tasks = await s.tasks.list(ctx.userId, { view: 'all', goalId: g.id });
        return {
          goal: {
            id: g.id,
            title: clip(g.title),
            status: g.status,
            targetDate: g.targetDate,
            progress: g.progress,
          },
          truncated: tasks.length > LIST_LIMIT,
          tasks: tasks
            .slice(0, LIST_LIMIT)
            .map((t) => ({ id: t.id, title: clip(t.title), status: t.status, dueDate: t.dueDate })),
        };
      },
    }),
    defineTool({
      name: 'list_reminders',
      version: 1,
      risk: 'read',
      description: 'List the user’s reminders.',
      input: z.strictObject({ status: z.optional(reminderStatusSchema) }),
      async run(ctx, input) {
        const reminders = await s.reminders.list(ctx.userId, input.status);
        return {
          total: reminders.length,
          truncated: reminders.length > LIST_LIMIT,
          reminders: reminders.slice(0, LIST_LIMIT).map((r) => ({
            id: r.id,
            title: clip(r.title),
            status: r.status,
            recurrence: r.recurrence,
            time: r.time,
            timezone: r.timezone,
            nextDueAt: r.nextDueAt,
          })),
        };
      },
    }),
    defineTool({
      name: 'get_daily_briefing',
      version: 1,
      risk: 'read',
      description: 'Today’s briefing computed from the user’s data (counts and lists).',
      input: z.strictObject({}),
      async run(ctx) {
        const b = await s.briefing.briefing(ctx.userId);
        const brief = (
          list: { id: string; title: string; status: string; dueDate: string | null }[],
        ) =>
          list
            .slice(0, 20)
            .map((t) => ({ id: t.id, title: clip(t.title), status: t.status, dueDate: t.dueDate }));
        return {
          date: b.date,
          timezone: b.timezone,
          counts: b.counts,
          overdue: brief(b.overdue),
          dueToday: brief(b.dueToday),
          inProgress: brief(b.inProgress),
          upcoming: brief(b.upcoming),
          reminders: b.reminders
            .slice(0, 20)
            .map((r) => ({ id: r.id, title: clip(r.title), at: r.at })),
        };
      },
    }),
    defineTool({
      name: 'get_week_plan',
      version: 1,
      risk: 'read',
      description:
        'The week’s tasks and reminders plus a proposed plan (proposal only; applies nothing).',
      input: z.strictObject({ weekStart: z.optional(localDateSchema) }),
      async run(ctx, input) {
        const w = await s.briefing.week(ctx.userId, input.weekStart);
        return {
          weekStart: w.weekStart,
          weekEnd: w.weekEnd,
          today: w.today,
          days: w.days.map((d) => ({
            date: d.date,
            tasks: d.tasks
              .slice(0, 20)
              .map((t) => ({ id: t.id, title: clip(t.title), status: t.status })),
            reminders: d.reminders.length,
          })),
          overdue: w.overdue.length,
          unscheduled: w.unscheduled.length,
          proposedChanges: w.proposedChanges.map((c) => ({
            taskId: c.taskId,
            fromDueDate: c.fromDueDate,
            toDueDate: c.toDueDate,
          })),
        };
      },
    }),

    // --- Write tools (always need the user's approval) --------------------------------
    defineTool({
      name: 'create_task',
      version: 1,
      risk: 'write',
      description: 'Create a task for the user.',
      input: createTaskRequestSchema,
      async resourceHash(db, ctx, input) {
        await assertGoalOwned(db, ctx.userId, input.goalId);
        return null;
      },
      effects: (_db, _ctx, input) =>
        Promise.resolve({
          kind: 'create_task',
          fields: fieldsOf(input),
          priority: input.priority ?? 'medium',
          dueDate: input.dueDate ?? null,
          goalId: input.goalId ?? null,
        }),
      async execute(db, ctx, input) {
        const row = await s.tasks.createIn(db, ctx.userId, input);
        return { taskId: row.id };
      },
      autonomy: 'plans',
      async undo(db, ctx, result) {
        await db.task.deleteMany({ where: { id: String(result['taskId']), userId: ctx.userId } });
      },
    }),
    defineTool({
      name: 'update_task',
      version: 1,
      risk: 'write',
      description: 'Change a task’s title, notes, priority or goal.',
      input: z
        .strictObject({
          taskId: uuid,
          title: title.optional(),
          notes: notes.optional(),
          priority: z.optional(prioritySchema),
          goalId: uuid.nullable().optional(),
        })
        .refine((v) => Object.keys(v).length > 1, 'Nothing to change'),
      async resourceHash(db, ctx, input, lock) {
        const [task] = await ownedTasks(db, ctx.userId, [input.taskId], lock);
        await assertGoalOwned(db, ctx.userId, input.goalId);
        return taskStateHash(task);
      },
      effects: (_db, _ctx, input) =>
        Promise.resolve({
          kind: 'update_task',
          taskId: input.taskId,
          changedFields: fieldsOf(input, ['taskId']),
          ...(input.priority ? { priority: input.priority } : {}),
          ...(input.goalId !== undefined ? { goalId: input.goalId } : {}),
        }),
      async execute(db, ctx, input) {
        const { taskId, ...changes } = input;
        await s.tasks.updateIn(db, ctx.userId, taskId, changes);
        return { taskId };
      },
    }),
    defineTool({
      name: 'complete_task',
      version: 1,
      risk: 'write',
      description: 'Mark a task as done.',
      input: z.strictObject({ taskId: uuid }),
      async resourceHash(db, ctx, input, lock) {
        const [task] = await ownedTasks(db, ctx.userId, [input.taskId], lock);
        if (task.status === 'done')
          throw new ToolError('precondition_failed', 'The task is already done');
        return taskStateHash(task);
      },
      effects: (_db, _ctx, input) =>
        Promise.resolve({ kind: 'complete_task', taskId: input.taskId }),
      async execute(db, ctx, input) {
        await s.tasks.updateIn(db, ctx.userId, input.taskId, { status: 'done' });
        return { taskId: input.taskId };
      },
    }),
    defineTool({
      name: 'postpone_task',
      version: 1,
      risk: 'write',
      description: 'Move a task’s due date to a later day.',
      input: z.strictObject({ taskId: uuid, dueDate: localDateSchema }),
      async resourceHash(db, ctx, input, lock) {
        const [task] = await ownedTasks(db, ctx.userId, [input.taskId], lock);
        if (task.status === 'done')
          throw new ToolError('precondition_failed', 'The task is already done');
        if (input.dueDate < ctx.time.today) {
          throw new ToolError('invalid_arguments', 'The new due date is in the past', ['dueDate']);
        }
        return taskStateHash(task);
      },
      async effects(db, ctx, input) {
        const [task] = await ownedTasks(db, ctx.userId, [input.taskId], false);
        return {
          kind: 'postpone_task',
          taskId: input.taskId,
          fromDueDate: date(task.dueDate),
          toDueDate: input.dueDate,
        };
      },
      async execute(db, ctx, input) {
        await s.tasks.updateIn(db, ctx.userId, input.taskId, { dueDate: input.dueDate });
        return { taskId: input.taskId };
      },
    }),
    defineTool({
      name: 'create_reminder',
      version: 1,
      risk: 'write',
      description: 'Create a reminder at a local date and time, optionally repeating.',
      input: createReminderRequestSchema,
      resourceHash: () => Promise.resolve(null),
      effects: (_db, ctx, input) =>
        Promise.resolve({
          kind: 'create_reminder',
          fields: fieldsOf(input),
          date: input.date,
          time: input.time,
          recurrence: input.recurrence ?? 'none',
          timezone: ctx.time.timezone,
        }),
      async execute(db, ctx, input) {
        const row = await s.reminders.createIn(db, ctx.userId, input, ctx.time);
        return { reminderId: row.id, nextDueAt: row.nextDueAt?.toISOString() ?? null };
      },
      autonomy: 'plans',
      async undo(db, ctx, result) {
        await db.reminder.deleteMany({
          where: { id: String(result['reminderId']), userId: ctx.userId },
        });
      },
    }),
    defineTool({
      name: 'update_reminder',
      version: 1,
      risk: 'write',
      description: 'Change a reminder’s title, notes, date, time or repeat rule.',
      input: z
        .strictObject({
          reminderId: uuid,
          title: title.optional(),
          notes: notes.optional(),
          date: z.optional(localDateSchema),
          time: z.optional(localTimeSchema),
          recurrence: z.optional(recurrenceSchema),
        })
        .refine((v) => Object.keys(v).length > 1, 'Nothing to change'),
      async resourceHash(db, ctx, input, lock) {
        return reminderStateHash(await ownedReminder(db, ctx.userId, input.reminderId, lock));
      },
      effects: (_db, _ctx, input) =>
        Promise.resolve({
          kind: 'update_reminder',
          reminderId: input.reminderId,
          changedFields: fieldsOf(input, ['reminderId']),
          ...(input.date ? { date: input.date } : {}),
          ...(input.time ? { time: input.time } : {}),
          ...(input.recurrence ? { recurrence: input.recurrence } : {}),
        }),
      async execute(db, ctx, input) {
        const { reminderId, ...changes } = input;
        const row = await s.reminders.updateIn(db, ctx.userId, reminderId, changes, ctx.time);
        return { reminderId, nextDueAt: row.nextDueAt?.toISOString() ?? null };
      },
    }),
    defineTool({
      name: 'snooze_reminder',
      version: 1,
      risk: 'write',
      description: 'Postpone a reminder’s next occurrence by minutes or to a local date and time.',
      // One object (not a union): model tool schemas must be a top-level object.
      input: z
        .strictObject({
          reminderId: uuid,
          minutes: z
            .number()
            .int()
            .min(1)
            .max(60 * 24 * 30)
            .optional(),
          date: z.optional(localDateSchema),
          time: z.optional(localTimeSchema),
        })
        .refine(
          (v) =>
            v.minutes !== undefined
              ? v.date === undefined && v.time === undefined
              : v.date !== undefined && v.time !== undefined,
          'Give either minutes, or both date and time',
        ),
      async resourceHash(db, ctx, input, lock) {
        const reminder = await ownedReminder(db, ctx.userId, input.reminderId, lock);
        if (reminder.status !== 'active')
          throw new ToolError('precondition_failed', 'The reminder is not active');
        return reminderStateHash(reminder);
      },
      async effects(db, ctx, input) {
        const reminder = await ownedReminder(db, ctx.userId, input.reminderId, false);
        const until =
          input.minutes !== undefined
            ? new Date(ctx.time.now.getTime() + input.minutes * 60_000)
            : localToUtc(input.date!, input.time!, reminder.timezone);
        return {
          kind: 'snooze_reminder',
          reminderId: input.reminderId,
          until: until.toISOString(),
        };
      },
      async execute(db, ctx, input) {
        const snooze =
          input.minutes !== undefined
            ? { minutes: input.minutes }
            : { date: input.date!, time: input.time! };
        const row = await s.reminders.snoozeIn(
          db,
          ctx.userId,
          input.reminderId,
          snooze,
          ctx.time.now,
        );
        return { reminderId: input.reminderId, nextDueAt: row.nextDueAt?.toISOString() ?? null };
      },
    }),

    // --- Bulk tool (approval lists every change) --------------------------------------
    defineTool({
      name: 'apply_week_plan',
      version: 1,
      risk: 'bulk',
      description:
        'Change several tasks’ due dates (e.g. a proposed week plan). Every change is listed for approval.',
      input: z.strictObject({
        changes: z
          .array(
            z.strictObject({
              taskId: uuid,
              expectedDueDate: z.nullable(localDateSchema),
              dueDate: localDateSchema,
            }),
          )
          .min(1)
          .max(20)
          .refine(
            (c) => new Set(c.map((x) => x.taskId)).size === c.length,
            'Each task may appear once',
          ),
      }),
      async resourceHash(db, ctx, input, lock) {
        return tasksStateHash(
          await ownedTasks(
            db,
            ctx.userId,
            input.changes.map((c) => c.taskId),
            lock,
          ),
        );
      },
      effects: (_db, _ctx, input) =>
        Promise.resolve({
          kind: 'apply_week_plan',
          changes: input.changes.map((c) => ({
            taskId: c.taskId,
            from: c.expectedDueDate,
            to: c.dueDate,
          })),
        }),
      async execute(db, ctx, input) {
        const outcome = await s.briefing.applyIn(db, ctx.userId, input);
        return { applied: outcome.applied, conflicts: outcome.conflicts };
      },
    }),
  ];
}
