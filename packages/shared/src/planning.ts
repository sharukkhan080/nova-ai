import * as z from 'zod/mini';
import { providerIdSchema, modelIdSchema } from './chat.js';
import { usedMemorySchema } from './memory.js';

export const PLANNING_TITLE_MAX = 200;
export const PLANNING_NOTES_MAX = 2000;

/** Calendar date in the user's timezone, "YYYY-MM-DD". */
export const localDateSchema = z.string().check(
  z.regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Use a date in YYYY-MM-DD format' }),
  z.refine(
    (value) => {
      const d = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
    },
    { error: 'Not a valid calendar date' },
  ),
);
/** Wall-clock time "HH:mm" (24h). */
export const localTimeSchema = z
  .string()
  .check(z.regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'Use a time in HH:mm format' }));

const titleSchema = z.string().check(
  z.trim(),
  z.minLength(1, { error: 'Title is required' }),
  z.maxLength(PLANNING_TITLE_MAX, {
    error: `Title must be at most ${PLANNING_TITLE_MAX} characters`,
  }),
  z.refine((v) => !/[\r\n]/.test(v), { error: 'Title must be a single line' }),
);
const notesSchema = z.string().check(z.trim(), z.maxLength(PLANNING_NOTES_MAX));

export const prioritySchema = z.enum(['low', 'medium', 'high']);
export const goalStatusSchema = z.enum(['active', 'completed', 'archived']);
export const taskStatusSchema = z.enum(['todo', 'in_progress', 'done']);
export const reminderStatusSchema = z.enum(['active', 'completed', 'cancelled']);
export const recurrenceSchema = z.enum(['none', 'daily', 'weekdays', 'weekly', 'monthly']);
export const taskViewSchema = z.enum(['today', 'upcoming', 'overdue', 'completed', 'open', 'all']);

// --- Goals ------------------------------------------------------------------------

export const goalSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string(),
  status: goalStatusSchema,
  priority: prioritySchema,
  targetDate: z.nullable(z.string()),
  /** Derived from the goal's tasks in the database (never estimated). */
  progress: z.object({ done: z.number(), total: z.number() }),
  overdue: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  completedAt: z.nullable(z.iso.datetime()),
});

export const createGoalRequestSchema = z.strictObject({
  title: titleSchema,
  description: z.optional(notesSchema),
  priority: z.optional(prioritySchema),
  targetDate: z.optional(z.nullable(localDateSchema)),
});
export const updateGoalRequestSchema = z.strictObject({
  title: z.optional(titleSchema),
  description: z.optional(notesSchema),
  priority: z.optional(prioritySchema),
  targetDate: z.optional(z.nullable(localDateSchema)),
  status: z.optional(goalStatusSchema),
});
export const deleteGoalQuerySchema = z.object({
  /** What happens to the goal's tasks: keep them without a goal, or delete them. */
  tasks: z.enum(['detach', 'delete']),
});

// --- Tasks ------------------------------------------------------------------------

export const taskSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  notes: z.string(),
  status: taskStatusSchema,
  priority: prioritySchema,
  dueDate: z.nullable(z.string()),
  goal: z.nullable(z.object({ id: z.uuid(), title: z.string() })),
  source: z.enum(['manual', 'suggestion']),
  sourceConversationId: z.nullable(z.uuid()),
  overdue: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  completedAt: z.nullable(z.iso.datetime()),
});

const taskFields = {
  title: titleSchema,
  notes: z.optional(notesSchema),
  priority: z.optional(prioritySchema),
  dueDate: z.optional(z.nullable(localDateSchema)),
  goalId: z.optional(z.nullable(z.uuid())),
};
export const createTaskRequestSchema = z.strictObject(taskFields);
export const updateTaskRequestSchema = z.strictObject({
  title: z.optional(titleSchema),
  notes: z.optional(notesSchema),
  priority: z.optional(prioritySchema),
  dueDate: z.optional(z.nullable(localDateSchema)),
  goalId: z.optional(z.nullable(z.uuid())),
  status: z.optional(taskStatusSchema),
});
/** Create several confirmed tasks at once (e.g. accepted suggestions). */
export const createTasksBatchRequestSchema = z.strictObject({
  tasks: z.array(z.strictObject(taskFields)).check(z.minLength(1), z.maxLength(20)),
  sourceConversationId: z.optional(z.uuid()),
});
export const taskListQuerySchema = z.object({
  view: z.optional(taskViewSchema),
  goalId: z.optional(z.uuid()),
});

/** A task EVA proposes from a conversation. Nothing is created until the user confirms. */
export const taskSuggestionSchema = z.object({
  title: z.string(),
  notes: z.string(),
  priority: prioritySchema,
  dueDate: z.nullable(z.string()),
  goalId: z.nullable(z.uuid()),
});
export const taskSuggestionsResponseSchema = z.object({
  suggestions: z.array(taskSuggestionSchema),
  skipped: z.number(),
});

// --- Reminders ----------------------------------------------------------------------

export const reminderSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  notes: z.string(),
  status: reminderStatusSchema,
  recurrence: recurrenceSchema,
  date: z.string(),
  time: z.string(),
  timezone: z.string(),
  nextDueAt: z.nullable(z.iso.datetime()),
  lastFiredAt: z.nullable(z.iso.datetime()),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const createReminderRequestSchema = z.strictObject({
  title: titleSchema,
  notes: z.optional(notesSchema),
  /** Local date and time in the user's timezone. */
  date: localDateSchema,
  time: localTimeSchema,
  recurrence: z.optional(recurrenceSchema),
});
export const updateReminderRequestSchema = z.strictObject({
  title: z.optional(titleSchema),
  notes: z.optional(notesSchema),
  date: z.optional(localDateSchema),
  time: z.optional(localTimeSchema),
  recurrence: z.optional(recurrenceSchema),
});
/** Postpone the next occurrence by minutes, or to a local date and time. */
export const snoozeReminderRequestSchema = z.union([
  z.strictObject({ minutes: z.number().check(z.int(), z.minimum(1), z.maximum(60 * 24 * 30)) }),
  z.strictObject({ date: localDateSchema, time: localTimeSchema }),
]);

// --- Notifications ------------------------------------------------------------------

export const notificationSchema = z.object({
  id: z.uuid(),
  reminderId: z.uuid(),
  title: z.string(),
  occurrenceAt: z.iso.datetime(),
  late: z.boolean(),
  skippedOccurrences: z.number(),
  createdAt: z.iso.datetime(),
  readAt: z.nullable(z.iso.datetime()),
});
export const notificationListSchema = z.object({
  notifications: z.array(notificationSchema),
  unread: z.number(),
});

// --- Briefing & weekly plan (database-derived facts) --------------------------------

export const taskSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  status: taskStatusSchema,
  priority: prioritySchema,
  dueDate: z.nullable(z.string()),
  goalTitle: z.nullable(z.string()),
});

export const briefingSchema = z.object({
  date: z.string(),
  timezone: z.string(),
  generatedAt: z.iso.datetime(),
  counts: z.object({
    overdue: z.number(),
    dueToday: z.number(),
    inProgress: z.number(),
    upcoming7Days: z.number(),
    completedToday: z.number(),
    open: z.number(),
    activeGoals: z.number(),
  }),
  overdue: z.array(taskSummarySchema),
  dueToday: z.array(taskSummarySchema),
  inProgress: z.array(taskSummarySchema),
  upcoming: z.array(taskSummarySchema),
  reminders: z.array(z.object({ id: z.uuid(), title: z.string(), at: z.iso.datetime() })),
  goals: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      targetDate: z.nullable(z.string()),
      progress: z.object({ done: z.number(), total: z.number() }),
      overdue: z.boolean(),
    }),
  ),
});

/** A change to an existing task's due date. Only applied when the user confirms it. */
export const proposedChangeSchema = z.object({
  taskId: z.uuid(),
  title: z.string(),
  fromDueDate: z.nullable(z.string()),
  toDueDate: z.string(),
  reason: z.string(),
});

export const weekPlanSchema = z.object({
  weekStart: z.string(),
  weekEnd: z.string(),
  today: z.string(),
  timezone: z.string(),
  days: z.array(
    z.object({
      date: z.string(),
      tasks: z.array(taskSummarySchema),
      reminders: z.array(z.object({ id: z.uuid(), title: z.string(), at: z.iso.datetime() })),
    }),
  ),
  overdue: z.array(taskSummarySchema),
  unscheduled: z.array(taskSummarySchema),
  goalsDue: z.array(z.object({ id: z.uuid(), title: z.string(), targetDate: z.string() })),
  /** Deterministic proposal (capacity-based), not applied until confirmed. */
  proposedChanges: z.array(proposedChangeSchema),
  dailyCapacity: z.number(),
});

export const applyChangesRequestSchema = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        taskId: z.uuid(),
        /** The due date the user saw; the change is skipped if the task changed since. */
        expectedDueDate: z.nullable(localDateSchema),
        dueDate: localDateSchema,
      }),
    )
    .check(z.minLength(1), z.maxLength(50)),
});
export const applyChangesResponseSchema = z.object({
  applied: z.array(z.uuid()),
  conflicts: z.array(z.object({ taskId: z.uuid(), reason: z.string() })),
});

export const planningAssistRequestSchema = z.strictObject({
  kind: z.enum(['briefing', 'week']),
  provider: providerIdSchema,
  model: modelIdSchema,
  date: z.optional(localDateSchema),
  /**
   * Explicit consent to include local-only memories in a request to a cloud
   * provider. Without it they are withheld.
   */
  allowLocalOnlyMemories: z.optional(z.boolean()),
});
export const planningAssistResponseSchema = z.object({
  /** Model-written summary of the facts it was given (labelled as AI output in the UI). */
  summary: z.string(),
  proposedChanges: z.array(proposedChangeSchema),
  usedMemories: z.array(usedMemorySchema),
  /** Relevant local-only memories not sent because the provider is in the cloud. */
  withheldLocalOnlyMemories: z.number(),
  provider: providerIdSchema,
  model: z.string(),
});

export const schedulerStatusSchema = z.object({
  enabled: z.boolean(),
  intervalSeconds: z.number(),
  lastRunAt: z.nullable(z.iso.datetime()),
  lastRunDurationMs: z.nullable(z.number()),
  lastError: z.nullable(z.string()),
  delivered: z.number(),
  runs: z.number(),
});

export type Priority = z.infer<typeof prioritySchema>;
export type GoalStatus = z.infer<typeof goalStatusSchema>;
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export type TaskView = z.infer<typeof taskViewSchema>;
export type Recurrence = z.infer<typeof recurrenceSchema>;
export type Goal = z.infer<typeof goalSchema>;
export type CreateGoalRequest = z.input<typeof createGoalRequestSchema>;
export type UpdateGoalRequest = z.input<typeof updateGoalRequestSchema>;
export type Task = z.infer<typeof taskSchema>;
export type CreateTaskRequest = z.input<typeof createTaskRequestSchema>;
export type UpdateTaskRequest = z.input<typeof updateTaskRequestSchema>;
export type CreateTasksBatchRequest = z.input<typeof createTasksBatchRequestSchema>;
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;
export type TaskSuggestion = z.infer<typeof taskSuggestionSchema>;
export type TaskSuggestionsResponse = z.infer<typeof taskSuggestionsResponseSchema>;
export type Reminder = z.infer<typeof reminderSchema>;
export type CreateReminderRequest = z.input<typeof createReminderRequestSchema>;
export type UpdateReminderRequest = z.input<typeof updateReminderRequestSchema>;
export type SnoozeReminderRequest = z.input<typeof snoozeReminderRequestSchema>;
export type Notification = z.infer<typeof notificationSchema>;
export type NotificationList = z.infer<typeof notificationListSchema>;
export type TaskSummary = z.infer<typeof taskSummarySchema>;
export type Briefing = z.infer<typeof briefingSchema>;
export type ProposedChange = z.infer<typeof proposedChangeSchema>;
export type WeekPlan = z.infer<typeof weekPlanSchema>;
export type ApplyChangesRequest = z.input<typeof applyChangesRequestSchema>;
export type ApplyChangesResponse = z.infer<typeof applyChangesResponseSchema>;
export type PlanningAssistRequest = z.input<typeof planningAssistRequestSchema>;
export type PlanningAssistResponse = z.infer<typeof planningAssistResponseSchema>;
export type SchedulerStatus = z.infer<typeof schedulerStatusSchema>;
