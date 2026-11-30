import type { ActionRisk, ActionStatus, ActionView } from '@nova/shared';
import { formatDate } from '../planning/format';

/** Names of the user's records, used to describe actions (which store ids only). */
export interface RecordNames {
  tasks: Map<string, string>;
  reminders: Map<string, string>;
  goals: Map<string, string>;
}

export const EMPTY_NAMES: RecordNames = {
  tasks: new Map(),
  reminders: new Map(),
  goals: new Map(),
};

const TOOL_LABELS: Record<string, string> = {
  google_calendar_list_events: 'Looked at your Google Calendar',
  google_calendar_find_free_time: 'Found free time in your calendar',
  google_calendar_create_event: 'Create a calendar event',
  gmail_send_email: 'Send an email',
  list_tasks: 'Looked at your tasks',
  get_task: 'Looked at a task',
  list_goals: 'Looked at your goals',
  get_goal: 'Looked at a goal',
  list_reminders: 'Looked at your reminders',
  get_daily_briefing: 'Looked at today’s briefing',
  get_week_plan: 'Looked at your week',
  create_task: 'Create a task',
  update_task: 'Edit a task',
  complete_task: 'Complete a task',
  postpone_task: 'Postpone a task',
  create_reminder: 'Create a reminder',
  update_reminder: 'Edit a reminder',
  snooze_reminder: 'Snooze a reminder',
  apply_week_plan: 'Apply a week plan',
  get_calendar_events: 'Looked at your calendar',
  search_history: 'Searched what you said before',
  open_website: 'Opened a website',
  remember: 'Remember something',
};

export const RISK_LABELS: Record<ActionRisk, string> = {
  read: 'Lookup',
  write: 'Change',
  bulk: 'Bulk change',
};

export const STATUS_LABELS: Record<ActionStatus, string> = {
  pending_approval: 'Waiting for approval',
  succeeded: 'Done',
  failed: 'Failed',
  rejected: 'Rejected',
  expired: 'Expired',
  undone: 'Undone',
};

const FAILURE_TEXT: Record<string, string> = {
  stale_resource: 'The record changed after this was proposed, so nothing was changed.',
  not_found: 'The record no longer exists, so nothing was changed.',
  precondition_failed:
    'This no longer applies (for example, it is already done). Nothing was changed.',
  tool_unavailable: 'EVA changed since this was proposed. Nothing was changed — ask again.',
  invalid_arguments: 'The proposal was not valid. Nothing was changed.',
  timeout: 'It took too long. Nothing was changed.',
};

/** A tool name the model used, as plain words (unknown names are shown as-is). */
/** Connected services by their name in tool names (mcp_github_…). */
const SERVICE_NAMES: Record<string, string> = { github: 'GitHub', jira: 'Jira' };

/**
 * A connected service's tool that only reads (search…, get…, list…, …read): its
 * chip says "Looked at", never "Change in" (a lookup must not look like a change).
 */
function isLookup(tool: string): boolean {
  return (
    /^(get|search|list|fetch|read|lookup|find|query)|(^|_)read$/.test(tool) &&
    !/(create|update|edit|add|delete|remove|merge|transition|comment|assign|write|set)/.test(tool)
  );
}

export function toolLabel(name: string): string {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  // A connected service's tool: mcp_<server>_<tool>.
  const mcp = /^mcp_([a-z0-9]+)_(.+)$/.exec(name);
  // Their names reach the UI lower-cased (createjiraissue): name the service instead.
  if (mcp) {
    const service = SERVICE_NAMES[mcp[1]] ?? `${mcp[1].charAt(0).toUpperCase()}${mcp[1].slice(1)}`;
    return isLookup(mcp[2]) ? `Looked at ${service}` : `Change in ${service}`;
  }
  return name;
}

/** Why an action ended the way it did (null while pending or when it simply succeeded). */
export function outcomeText(action: ActionView): string | null {
  switch (action.status) {
    case 'failed':
      return (
        FAILURE_TEXT[action.errorCode ?? ''] ?? 'It could not be completed. Nothing was changed.'
      );
    case 'rejected':
      if (action.errorCode === 'conversation_deleted') {
        return 'Withdrawn because its conversation was deleted. Nothing was changed.';
      }
      if (action.errorCode === 'reply_retried') {
        return 'Withdrawn because the reply was regenerated. Nothing was changed.';
      }
      return 'Rejected. Nothing was changed.';
    case 'expired':
      return 'Not approved within 10 minutes. Nothing was changed.';
    default:
      return null;
  }
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const quoted = (text: string | null | undefined) => (text ? `“${text}”` : null);

/**
 * Plain-language lines describing what an action does. While pending, the
 * proposed arguments (the user's own text) are shown; afterwards only the
 * stored effects remain (ids, dates, field names), so names are looked up.
 */
export function summarize(action: ActionView, names: RecordNames = EMPTY_NAMES): string[] {
  const args = action.args ?? {};
  const fx = action.effects;
  const task = (id: unknown) => quoted(names.tasks.get(str(id) ?? '')) ?? 'a task';
  const reminder = (id: unknown) => quoted(names.reminders.get(str(id) ?? '')) ?? 'a reminder';
  const goal = (id: unknown) => quoted(names.goals.get(str(id) ?? '')) ?? 'a goal';
  const fields = (list: unknown) => (Array.isArray(list) ? (list as string[]) : []);
  const lines: (string | null)[] = [];

  switch (action.tool) {
    case 'create_task':
      // A finished action keeps ids only: name the task from the user's records.
      lines.push(
        `New task ${quoted(str(args['title'])) ?? task(action.result?.['taskId']) ?? ''}`.trim(),
      );
      if (str(fx['dueDate'])) lines.push(`Due ${formatDate(str(fx['dueDate']))}`);
      if (str(fx['priority'])) lines.push(`Priority: ${str(fx['priority'])}`);
      if (str(fx['goalId'])) lines.push(`Goal: ${goal(fx['goalId'])}`);
      break;
    case 'update_task':
      lines.push(`Edit ${task(fx['taskId'])}`);
      for (const field of fields(fx['changedFields'])) {
        if (field === 'title') {
          lines.push(`New title: ${quoted(str(args['title'])) ?? '(changed)'}`);
        } else if (field === 'notes') lines.push('Notes changed');
        else if (field === 'priority') lines.push(`Priority: ${str(fx['priority']) ?? 'changed'}`);
        else if (field === 'goalId') {
          lines.push(fx['goalId'] ? `Goal: ${goal(fx['goalId'])}` : 'Remove from its goal');
        }
      }
      break;
    case 'complete_task':
      lines.push(`Mark ${task(fx['taskId'])} as done`);
      break;
    case 'postpone_task':
      lines.push(`Move ${task(fx['taskId'])}`);
      lines.push(`${formatDate(str(fx['fromDueDate']))} → ${formatDate(str(fx['toDueDate']))}`);
      break;
    case 'create_reminder': {
      lines.push(
        `New reminder ${quoted(str(args['title'])) ?? reminder(action.result?.['reminderId']) ?? ''}`.trim(),
      );
      const repeat = str(fx['recurrence']);
      lines.push(
        `${formatDate(str(fx['date']))} at ${str(fx['time']) ?? '?'}` +
          (repeat && repeat !== 'none' ? `, repeats ${repeat}` : ''),
      );
      break;
    }
    case 'update_reminder':
      lines.push(`Edit ${reminder(fx['reminderId'])}`);
      if (str(fx['date']) || str(fx['time'])) {
        lines.push(`When: ${formatDate(str(fx['date']))} ${str(fx['time']) ?? ''}`.trim());
      }
      if (str(fx['recurrence'])) lines.push(`Repeats: ${str(fx['recurrence'])}`);
      if (fields(fx['changedFields']).includes('title')) {
        lines.push(`New title: ${quoted(str(args['title'])) ?? '(changed)'}`);
      }
      break;
    case 'snooze_reminder': {
      const until = str(fx['until']);
      lines.push(`Snooze ${reminder(fx['reminderId'])}`);
      if (until) lines.push(`Until ${new Date(until).toLocaleString()}`);
      break;
    }
    case 'apply_week_plan': {
      const changes = Array.isArray(fx['changes'])
        ? (fx['changes'] as { taskId?: unknown; from?: unknown; to?: unknown }[])
        : [];
      lines.push(`Change ${changes.length} due ${changes.length === 1 ? 'date' : 'dates'}`);
      for (const c of changes) {
        lines.push(`${task(c.taskId)}: ${formatDate(str(c.from))} → ${formatDate(str(c.to))}`);
      }
      break;
    }
    case 'remember':
      lines.push(
        str(args['content'])
          ? `Remember ${quoted(str(args['content']))}`
          : 'Saved a memory about you',
      );
      if (str(fx['category'])) lines.push(`Kind: ${str(fx['category'])}`);
      lines.push('Used with local models only (change it on the Memory page)');
      break;
    default:
      if (fx['kind'] === 'mcp') {
        // A connected service: show exactly what will be sent while it waits for approval.
        lines.push(
          `${sentence(str(fx['tool']) ?? 'Run a tool')} on ${str(fx['server']) ?? 'a connected service'}`,
        );
        // The parts a person checks first (title, summary, body…), then the rest; internal
        // ids that mean nothing to a reader (e.g. Atlassian's cloudId) are left out.
        const entries = Object.entries(args)
          .filter(([key]) => !HIDDEN_ARGS.test(key))
          .sort(([a], [b]) => rank(a) - rank(b));
        for (const [key, value] of entries.slice(0, 8)) {
          const text = typeof value === 'string' ? value : JSON.stringify(value);
          lines.push(`${label(key)}: ${text.length > 160 ? `${text.slice(0, 159)}…` : text}`);
        }
      } else {
        lines.push(toolLabel(action.tool));
      }
  }
  return lines.filter((l): l is string => !!l);
}

/** "createJiraIssue" / "create_pull_request" → "Create Jira issue" / "Create pull request". */
function sentence(tool: string): string {
  const words = tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const HIDDEN_ARGS = /^(cloud_?id|site_?id|tenant_?id)$/i;
const FIRST_ARGS = ['summary', 'title', 'name', 'subject', 'body', 'description', 'comment'];
const rank = (key: string) => {
  const i = FIRST_ARGS.indexOf(key.toLowerCase());
  return i < 0 ? FIRST_ARGS.length : i;
};
/** "issueTypeName" → "Issue type name". */
const label = (key: string) => sentence(key);

/** Milliseconds left to approve (0 when expired or not pending). */
export function remainingMs(action: ActionView, now: number): number {
  if (action.status !== 'pending_approval' || !action.expiresAt) return 0;
  return Math.max(0, new Date(action.expiresAt).getTime() - now);
}

export function formatCountdown(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
