import type { BriefingService } from '../planning/briefing.service.js';
import type { GoalsService } from '../planning/goals.service.js';
import type { RemindersService } from '../planning/reminders.service.js';
import type { TasksService } from '../planning/tasks.service.js';
import type { Db } from '../prisma/db.js';
import { withTimeout } from './actions.service.js';
import { planningTools } from './planning-tools.js';
import type { ReadTool, ToolContext, WriteTool } from './tool.js';
import { ToolError } from './tool.js';
import { boundOutput, MAX_OUTPUT_BYTES, ToolRegistry } from './tool-registry.js';

const SECRET = 'Call the bank about account 12345678';
const TASK_ID = '11111111-1111-4111-8111-111111111111';
const ctx: ToolContext = {
  userId: '22222222-2222-4222-8222-222222222222',
  time: { timezone: 'Europe/Berlin', now: new Date('2026-10-28T10:00:00Z'), today: '2026-10-28' },
  cloud: false,
};

const longTask = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  title: 'x'.repeat(500),
  notes: 'n'.repeat(5000),
  status: 'todo',
  priority: 'medium',
  dueDate: null,
  goal: null,
  overdue: false,
});

function registry(tasks: object[] = []) {
  const services = {
    tasks: { list: () => Promise.resolve(tasks) } as unknown as TasksService,
    goals: {} as GoalsService,
    reminders: {} as RemindersService,
    briefing: {} as BriefingService,
  };
  return new ToolRegistry(planningTools(services));
}

const expectToolError = (fn: () => unknown, code: string) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ToolError);
    expect((error as ToolError).code).toBe(code);
    return error as ToolError;
  }
  throw new Error('expected a ToolError');
};

describe('ToolRegistry', () => {
  it('exposes only the allowlisted tools, each with a risk level', () => {
    const tools = registry().list();
    expect(tools.map((t) => `${t.name}:${t.risk}`).sort()).toEqual([
      'apply_week_plan:bulk',
      'complete_task:write',
      'create_reminder:write',
      'create_task:write',
      'get_daily_briefing:read',
      'get_goal:read',
      'get_task:read',
      'get_week_plan:read',
      'list_goals:read',
      'list_reminders:read',
      'list_tasks:read',
      'postpone_task:write',
      'snooze_reminder:write',
      'update_reminder:write',
      'update_task:write',
    ]);
    // No destructive tools in this milestone.
    expect(tools.some((t) => /delete|cancel|remove/.test(t.name))).toBe(false);
  });

  it('rejects unknown tools, including prototype keys and non-strings', () => {
    const r = registry();
    for (const name of ['delete_task', '__proto__', 'constructor', '', 42 as unknown as string]) {
      expectToolError(() => r.get(name), 'unknown_tool');
    }
  });

  it('rejects duplicate or malformed tool names at construction', () => {
    const [tool] = registry().list();
    expect(() => new ToolRegistry([tool, tool])).toThrow(/Duplicate/);
    expect(() => new ToolRegistry([{ ...tool, name: 'Bad Name' }])).toThrow(/Invalid tool name/);
  });

  it('rejects invalid arguments with field paths only, never the submitted values', () => {
    const r = registry();
    const cases: [string, unknown][] = [
      ['create_task', { title: SECRET, priority: 'urgent' }],
      ['create_task', { title: SECRET, extra: SECRET }], // unknown fields are refused
      ['postpone_task', { taskId: 'not-a-uuid', dueDate: '2026-13-40' }],
      ['update_task', { taskId: TASK_ID }], // nothing to change
      ['apply_week_plan', { changes: [] }],
      ['list_tasks', { limit: 1000 }],
      ['create_task', null],
      ['create_task', [SECRET]],
    ];
    for (const [name, args] of cases) {
      const tool = r.get(name);
      const error = expectToolError(() => r.parse(tool, args), 'invalid_arguments');
      expect(error.issues.length).toBeGreaterThan(0);
      expect(JSON.stringify({ message: error.message, issues: error.issues })).not.toContain(
        '12345678',
      );
    }
  });

  it('rejects user ids in tool arguments (the user always comes from the session)', () => {
    const r = registry();
    const tool = r.get('create_task') as WriteTool<unknown>;
    expectToolError(() => r.parse(tool, { title: 'ok', userId: ctx.userId }), 'invalid_arguments');
  });

  it('rejects duplicate tasks and oversized bulk changes', () => {
    const r = registry();
    const tool = r.get('apply_week_plan') as WriteTool<unknown>;
    const change = { taskId: TASK_ID, expectedDueDate: null, dueDate: '2026-10-30' };
    expectToolError(() => r.parse(tool, { changes: [change, change] }), 'invalid_arguments');
    const many = Array.from({ length: 21 }, (_, i) => ({ ...change, taskId: longTask(i).id }));
    expectToolError(() => r.parse(tool, { changes: many }), 'invalid_arguments');
  });
});

describe('read-tool output limits', () => {
  it('clips text fields and caps list length', async () => {
    const tool = registry(Array.from({ length: 80 }, (_, i) => longTask(i))).get(
      'list_tasks',
    ) as ReadTool<unknown>;
    const out = await tool.run(ctx, { limit: 50 });
    const tasks = out['tasks'] as { title: string; notes?: string }[];
    expect(tasks).toHaveLength(50);
    expect(out['truncated']).toBe(true);
    expect(tasks.every((t) => t.title.length <= 200 && t.notes === undefined)).toBe(true);
  });

  it('bounds serialized output to 16 KB, marking it truncated', () => {
    const big = { items: Array.from({ length: 400 }, (_, i) => ({ i, text: 'y'.repeat(200) })) };
    const out = boundOutput(big);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(out['truncated']).toBe(true);
    expect((out['items'] as unknown[]).length).toBeGreaterThan(0);
    expect(big.items).toHaveLength(400); // input untouched
  });

  it('leaves small output unchanged and refuses output that cannot be bounded', () => {
    expect(boundOutput({ a: 1, list: [1, 2] })).toEqual({ a: 1, list: [1, 2] });
    expectToolError(
      () => boundOutput({ blob: 'z'.repeat(MAX_OUTPUT_BYTES + 1) }),
      'output_too_large',
    );
  });

  it('times out slow tools', async () => {
    await expect(withTimeout(new Promise(() => undefined), 20)).rejects.toMatchObject({
      code: 'timeout',
    });
  });
});

describe('write-tool effects (audit redaction)', () => {
  const db = {} as Db;

  it('records field names, ids, dates and enums — never titles or notes', async () => {
    const r = registry();
    const create = r.get('create_task') as WriteTool<unknown>;
    const input = r.parse(create, {
      title: SECRET,
      notes: SECRET,
      priority: 'high',
      dueDate: '2026-10-30',
    });
    const effects = await create.effects(db, ctx, input);
    expect(effects).toEqual({
      kind: 'create_task',
      fields: ['dueDate', 'notes', 'priority', 'title'],
      priority: 'high',
      dueDate: '2026-10-30',
      goalId: null,
    });

    const update = r.get('update_task') as WriteTool<unknown>;
    const changes = r.parse(update, { taskId: TASK_ID, title: SECRET, notes: SECRET });
    const updateEffects = await update.effects(db, ctx, changes);
    expect(updateEffects).toEqual({
      kind: 'update_task',
      taskId: TASK_ID,
      changedFields: ['notes', 'title'],
    });

    const reminder = r.get('create_reminder') as WriteTool<unknown>;
    const reminderInput = r.parse(reminder, { title: SECRET, date: '2026-10-30', time: '09:00' });
    const reminderEffects = await reminder.effects(db, ctx, reminderInput);
    for (const value of [effects, updateEffects, reminderEffects]) {
      expect(JSON.stringify(value)).not.toContain('bank');
    }
  });
});
