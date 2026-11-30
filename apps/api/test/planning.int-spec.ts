import {
  briefingSchema,
  goalSchema,
  notificationListSchema,
  reminderSchema,
  type Task,
  taskSchema,
  taskSuggestionsResponseSchema,
  weekPlanSchema,
} from '@nova/shared';
import { ReminderScheduler } from '../src/planning/reminder-scheduler.js';
import { type ScriptedProvider, scriptedProviders, turnText } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  FixedClock,
  registerUser,
  type TestApp,
} from './support/test-app.js';

// Wednesday 28 Oct 2026, 10:00 UTC = 11:00 in Berlin (CET, after the DST change on 25 Oct).
const NOW = '2026-10-28T10:00:00.000Z';

describe('Planning (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let clock: FixedClock;
  let scheduler: ReminderScheduler;
  let providers: ReturnType<typeof scriptedProviders>;
  let client: BrowserClient;

  beforeAll(async () => {
    clock = new FixedClock(new Date(NOW));
    providers = scriptedProviders();
    t = await createTestApp({ providers, clock });
    scheduler = t.app.get(ReminderScheduler);
  });

  beforeEach(async () => {
    await t.reset();
    clock.set(NOW);
    for (const p of Object.values<ScriptedProvider>(providers)) {
      p.calls.length = 0;
      p.statusValue = { state: 'available' };
      p.script = { kind: 'reply', chunks: ['ok'] };
    }
    ({ client } = await registerUser(t.app));
    expect((await client.patch('/api/me', { timezone: 'Europe/Berlin' })).status).toBe(200);
  });

  afterAll(async () => {
    await t.close();
  });

  const task = async (body: object) =>
    taskSchema.parse((await client.post('/api/tasks', body)).body.task);
  const goal = async (body: object) =>
    goalSchema.parse((await client.post('/api/goals', body)).body.goal);
  const ids = (tasks: Task[]) => tasks.map((x) => x.title).sort();
  const view = async (v: string) =>
    ((await client.get(`/api/tasks?view=${v}`)).body as { tasks: Task[] }).tasks;
  const reminder = async (body: object) => {
    const res = await client.post('/api/reminders', body);
    expect(res.status).toBe(201);
    return reminderSchema.parse(res.body.reminder);
  };
  const notifications = async () =>
    notificationListSchema.parse((await client.get('/api/notifications')).body);

  describe('timezone', () => {
    it('validates the user timezone', async () => {
      expect((await client.patch('/api/me', { timezone: 'Mars/Olympus' })).status).toBe(400);
      expect((await client.get('/api/me')).body.user.timezone).toBe('Europe/Berlin');
    });

    it('decides "today" in the user’s timezone', async () => {
      await task({ title: 'Due Thursday', dueDate: '2026-10-29' });
      clock.set('2026-10-28T23:30:00Z'); // 00:30 on Thursday in Berlin
      expect(ids(await view('today'))).toEqual(['Due Thursday']);
      await client.patch('/api/me', { timezone: 'America/New_York' }); // still Wednesday there
      expect(await view('today')).toEqual([]);
    });
  });

  describe('goals and tasks', () => {
    it('creates, edits, completes, reopens and tracks progress from task records', async () => {
      const g = await goal({
        title: 'Run a half marathon',
        targetDate: '2026-12-01',
        priority: 'high',
      });
      const a = await task({ title: 'Buy shoes', goalId: g.id });
      await task({ title: 'Plan route', goalId: g.id });
      expect(g.progress).toEqual({ done: 0, total: 0 });

      const done = taskSchema.parse(
        (await client.patch(`/api/tasks/${a.id}`, { status: 'done' })).body.task,
      );
      expect(done.completedAt).not.toBeNull();
      expect(goalSchema.parse((await client.get(`/api/goals/${g.id}`)).body.goal).progress).toEqual(
        { done: 1, total: 2 },
      );

      const reopened = taskSchema.parse(
        (await client.patch(`/api/tasks/${a.id}`, { status: 'todo' })).body.task,
      );
      expect(reopened.completedAt).toBeNull();

      const edited = await client.patch(`/api/tasks/${a.id}`, {
        title: 'Buy running shoes',
        priority: 'high',
        dueDate: '2026-11-02',
        goalId: null,
      });
      expect(edited.body.task).toMatchObject({
        title: 'Buy running shoes',
        priority: 'high',
        dueDate: '2026-11-02',
        goal: null,
      });

      const completedGoal = await client.patch(`/api/goals/${g.id}`, { status: 'completed' });
      expect(completedGoal.body.goal).toMatchObject({
        status: 'completed',
        completedAt: expect.any(String),
      });
    });

    it('filters today, upcoming, overdue, completed and open', async () => {
      await task({ title: 'Overdue', dueDate: '2026-10-26' });
      await task({ title: 'Today', dueDate: '2026-10-28' });
      await task({ title: 'Upcoming', dueDate: '2026-10-30' });
      await task({ title: 'Someday' });
      const finished = await task({ title: 'Finished', dueDate: '2026-10-20' });
      await client.patch(`/api/tasks/${finished.id}`, { status: 'done' });

      expect(ids(await view('overdue'))).toEqual(['Overdue']);
      expect((await view('overdue'))[0].overdue).toBe(true);
      expect(ids(await view('today'))).toEqual(['Today']);
      expect(ids(await view('upcoming'))).toEqual(['Upcoming']);
      expect(ids(await view('completed'))).toEqual(['Finished']);
      expect(ids(await view('open'))).toEqual(['Overdue', 'Someday', 'Today', 'Upcoming']);
    });

    it('postpones a task by changing its due date', async () => {
      const x = await task({ title: 'Call bank', dueDate: '2026-10-27' });
      expect(x.overdue).toBe(true);
      const moved = taskSchema.parse(
        (await client.patch(`/api/tasks/${x.id}`, { dueDate: '2026-10-29' })).body.task,
      );
      expect(moved).toMatchObject({ dueDate: '2026-10-29', overdue: false });
    });

    it('deletes a goal keeping or deleting its tasks, as chosen', async () => {
      const keep = await goal({ title: 'Keep tasks' });
      const kept = await task({ title: 'Kept', goalId: keep.id });
      expect((await client.delete(`/api/goals/${keep.id}`)).status).toBe(400); // must choose
      expect((await client.delete(`/api/goals/${keep.id}?tasks=detach`)).status).toBe(204);
      expect((await client.get(`/api/tasks/${kept.id}`)).body.task.goal).toBeNull();

      const drop = await goal({ title: 'Drop tasks' });
      const dropped = await task({ title: 'Dropped', goalId: drop.id });
      await client.delete(`/api/goals/${drop.id}?tasks=delete`);
      expect((await client.get(`/api/tasks/${dropped.id}`)).status).toBe(404);
    });

    it('validates input', async () => {
      for (const body of [
        { title: '' },
        { title: 'x', dueDate: '2026-02-30' },
        { title: 'x', priority: 'urgent' },
        { title: 'x', status: 'done' },
        { title: 'a\nb' },
      ]) {
        expect((await client.post('/api/tasks', body)).status).toBe(400);
      }
      expect(
        (await client.post('/api/tasks', { title: 'x', goalId: crypto.randomUUID() })).status,
      ).toBe(400);
    });
  });

  describe('reminders and the scheduler', () => {
    it('delivers a one-off reminder once, at its local time', async () => {
      const r = await reminder({ title: 'Stand-up', date: '2026-10-28', time: '12:00' });
      expect(r.nextDueAt).toBe('2026-10-28T11:00:00.000Z'); // 12:00 Berlin = 11:00Z

      expect(await scheduler.runOnce(new Date('2026-10-28T10:59:59Z'))).toBe(0);
      expect(await scheduler.runOnce(new Date('2026-10-28T11:00:00Z'))).toBe(1);
      expect(await scheduler.runOnce(new Date('2026-10-28T11:05:00Z'))).toBe(0);

      const list = await notifications();
      expect(list.unread).toBe(1);
      expect(list.notifications[0]).toMatchObject({
        title: 'Stand-up',
        occurrenceAt: '2026-10-28T11:00:00.000Z',
        late: false,
      });
      expect((await client.get(`/api/reminders/${r.id}`)).body.reminder.nextDueAt).toBeNull();

      await client.post(`/api/notifications/${list.notifications[0].id}/read`);
      expect((await notifications()).unread).toBe(0);
    });

    it('rejects a one-off reminder in the past', async () => {
      expect(
        (
          await client.post('/api/reminders', {
            title: 'Too late',
            date: '2026-10-28',
            time: '09:00',
          })
        ).status,
      ).toBe(400);
    });

    it('folds missed occurrences of a recurring reminder into one late notification', async () => {
      const r = await reminder({
        title: 'Vitamins',
        date: '2026-10-28',
        time: '09:00',
        recurrence: 'daily',
      });
      expect(r.nextDueAt).toBe('2026-10-29T08:00:00.000Z'); // today's 09:00 already passed

      // The API was down from Thursday until Sunday noon.
      expect(await scheduler.runOnce(new Date('2026-11-01T12:00:00Z'))).toBe(1);
      const [n] = (await notifications()).notifications;
      expect(n).toMatchObject({
        occurrenceAt: '2026-10-29T08:00:00.000Z',
        late: true,
        skippedOccurrences: 3,
      });
      expect((await client.get(`/api/reminders/${r.id}`)).body.reminder.nextDueAt).toBe(
        '2026-11-02T08:00:00.000Z',
      );
    });

    it('never delivers the same occurrence twice — across restarts and concurrent runs', async () => {
      const r = await reminder({ title: 'Pay rent', date: '2026-10-28', time: '12:00' });
      await scheduler.runOnce(new Date('2026-10-28T11:00:00Z'));

      // Simulate a crash that left the reminder un-advanced, then a restarted process.
      await t.prisma.reminder.update({
        where: { id: r.id },
        data: { nextDueAt: new Date('2026-10-28T11:00:00Z') },
      });
      const restarted = await createTestApp({ providers, clock });
      try {
        expect(
          await restarted.app.get(ReminderScheduler).runOnce(new Date('2026-10-28T11:01:00Z')),
        ).toBe(0);
      } finally {
        await restarted.close();
      }
      expect((await notifications()).notifications).toHaveLength(1);

      // Concurrent runs (two instances) for a new occurrence still deliver once.
      await reminder({
        title: 'Water plants',
        date: '2026-10-28',
        time: '13:00',
        recurrence: 'daily',
      });
      const second = await createTestApp({ providers, clock });
      try {
        const at = new Date('2026-10-28T12:00:00Z');
        const results = await Promise.all([
          scheduler.runOnce(at),
          second.app.get(ReminderScheduler).runOnce(at),
          scheduler.runOnce(at),
        ]);
        expect(results.reduce((a, b) => a + b, 0)).toBe(1);
      } finally {
        await second.close();
      }
      expect(
        (await notifications()).notifications.filter((n) => n.title === 'Water plants'),
      ).toHaveLength(1);
    });

    it('snoozes, edits, completes and cancels', async () => {
      const once = await reminder({ title: 'Call mum', date: '2026-10-28', time: '12:00' });
      await scheduler.runOnce(new Date('2026-10-28T11:00:00Z'));
      clock.set('2026-10-28T11:00:00Z');

      const snoozed = await client.post(`/api/reminders/${once.id}/snooze`, { minutes: 15 });
      expect(snoozed.body.reminder.nextDueAt).toBe('2026-10-28T11:15:00.000Z');
      expect(await scheduler.runOnce(new Date('2026-10-28T11:15:00Z'))).toBe(1); // a new occurrence
      expect(
        (
          await client.post(`/api/reminders/${once.id}/snooze`, {
            date: '2026-10-28',
            time: '09:00',
          })
        ).status,
      ).toBe(400);

      const daily = await reminder({
        title: 'Journal',
        date: '2026-10-29',
        time: '21:00',
        recurrence: 'daily',
      });
      const edited = await client.patch(`/api/reminders/${daily.id}`, { time: '20:00' });
      expect(edited.body.reminder).toMatchObject({
        time: '20:00',
        nextDueAt: '2026-10-29T19:00:00.000Z',
      });

      const cancelled = await client.post(`/api/reminders/${daily.id}/cancel`);
      expect(cancelled.body.reminder).toMatchObject({ status: 'cancelled', nextDueAt: null });
      expect(await scheduler.runOnce(new Date('2026-10-30T20:00:00Z'))).toBe(0);
      expect((await client.post(`/api/reminders/${daily.id}/snooze`, { minutes: 5 })).status).toBe(
        409,
      );

      const done = await client.post(`/api/reminders/${once.id}/complete`);
      expect(done.body.reminder.status).toBe('completed');
      expect((await client.delete(`/api/reminders/${once.id}`)).status).toBe(204);
    });

    it('reports scheduler status without user data', async () => {
      await scheduler.tick();
      const status = (await client.get('/api/planning/scheduler')).body;
      expect(status).toMatchObject({ enabled: false, lastError: null });
      expect(status.runs).toBeGreaterThan(0);
    });
  });

  describe('briefing and weekly plan (database facts)', () => {
    async function fixtures() {
      const g = await goal({ title: 'Ship v1', targetDate: '2026-11-05' });
      const late = await goal({ title: 'Old goal', targetDate: '2026-10-01' });
      await task({ title: 'Overdue report', dueDate: '2026-10-26', priority: 'high' });
      await task({ title: 'Due today', dueDate: '2026-10-28', goalId: g.id });
      const wip = await task({ title: 'In progress', dueDate: '2026-10-30' });
      await client.patch(`/api/tasks/${wip.id}`, { status: 'in_progress' });
      await task({ title: 'Next week', dueDate: '2026-11-04' });
      await task({ title: 'Far away', dueDate: '2026-12-24' });
      await task({ title: 'Undated urgent', priority: 'high' });
      const done = await task({ title: 'Done today', goalId: g.id });
      await client.patch(`/api/tasks/${done.id}`, { status: 'done' });
      await reminder({ title: 'Dentist', date: '2026-10-28', time: '15:00' });
      await reminder({ title: 'Stretch', date: '2026-10-28', time: '18:00', recurrence: 'daily' });
      return { g, late };
    }

    it('daily briefing counts and lists exactly what is in the database', async () => {
      const { g, late } = await fixtures();
      const b = briefingSchema.parse((await client.get('/api/planning/briefing')).body);

      expect(b).toMatchObject({ date: '2026-10-28', timezone: 'Europe/Berlin' });
      expect(b.counts).toEqual({
        overdue: 1,
        dueToday: 1,
        inProgress: 1,
        upcoming7Days: 2,
        completedToday: 1,
        open: 6,
        activeGoals: 2,
      });
      expect(b.overdue.map((x) => x.title)).toEqual(['Overdue report']);
      expect(b.dueToday[0]).toMatchObject({ title: 'Due today', goalTitle: 'Ship v1' });
      expect(b.upcoming.map((x) => x.title)).toEqual(['In progress', 'Next week']);
      // Next 24 hours from 11:00 Berlin: Dentist 15:00 and Stretch 18:00 today (tomorrow 18:00 is beyond).
      expect(b.reminders.map((r) => [r.title, r.at])).toEqual([
        ['Dentist', '2026-10-28T14:00:00.000Z'],
        ['Stretch', '2026-10-28T17:00:00.000Z'],
      ]);
      expect(b.goals.map((x) => [x.id, x.overdue, x.progress])).toEqual([
        [late.id, true, { done: 0, total: 0 }],
        [g.id, false, { done: 1, total: 2 }],
      ]);
    });

    it('weekly plan places tasks and reminders by day and proposes, without applying', async () => {
      await fixtures();
      const w = weekPlanSchema.parse((await client.get('/api/planning/week')).body);

      expect([w.weekStart, w.weekEnd, w.today]).toEqual(['2026-10-26', '2026-11-01', '2026-10-28']);
      const day = (d: string) => w.days.find((x) => x.date === d)!;
      expect(day('2026-10-26').tasks.map((x) => x.title)).toEqual(['Overdue report']);
      expect(day('2026-10-28').tasks.map((x) => x.title)).toEqual(['Due today']);
      expect(day('2026-10-28').reminders.map((r) => r.title)).toEqual(['Dentist', 'Stretch']);
      expect(day('2026-11-01').reminders.map((r) => r.title)).toEqual(['Stretch']);
      expect(w.unscheduled.map((x) => x.title)).toEqual(['Undated urgent']);
      expect(w.proposedChanges.map((c) => [c.title, c.fromDueDate, c.toDueDate])).toEqual([
        ['Overdue report', '2026-10-26', '2026-10-28'],
        ['Undated urgent', null, '2026-10-28'],
      ]);
      // Nothing changed until the user confirms.
      expect((await view('overdue')).map((x) => x.title)).toEqual(['Overdue report']);
    });

    it('applies only confirmed changes, skipping tasks that changed since the proposal', async () => {
      await fixtures();
      const w = weekPlanSchema.parse((await client.get('/api/planning/week')).body);
      const [overdue, undated] = w.proposedChanges;
      await client.patch(`/api/tasks/${undated.taskId}`, { dueDate: '2026-11-20' }); // changed meanwhile

      const res = await client.post('/api/planning/apply', {
        changes: w.proposedChanges.map((c) => ({
          taskId: c.taskId,
          expectedDueDate: c.fromDueDate,
          dueDate: c.toDueDate,
        })),
      });

      expect(res.body).toEqual({
        applied: [overdue.taskId],
        conflicts: [{ taskId: undated.taskId, reason: 'Task changed since the plan was proposed' }],
      });
      expect((await client.get(`/api/tasks/${undated.taskId}`)).body.task.dueDate).toBe(
        '2026-11-20',
      );
      expect(await view('overdue')).toEqual([]);
    });

    it('works without any AI provider', async () => {
      providers.ollama.statusValue = { state: 'unavailable', reason: 'Ollama is not running.' };
      providers.anthropic.statusValue = { state: 'disabled', reason: 'Anthropic is not enabled.' };
      await fixtures();
      expect((await client.get('/api/planning/briefing')).status).toBe(200);
      expect((await client.get('/api/planning/week')).status).toBe(200);
      expect(providers.ollama.calls.length + providers.anthropic.calls.length).toBe(0);
    });
  });

  describe('AI assistance (proposals only)', () => {
    const assist = (body: object) => client.post('/api/planning/assist', body);
    const local = { provider: 'ollama', model: 'llama3.2:test' };
    const cloud = { provider: 'anthropic', model: 'claude-opus-5-5' };

    it('returns a summary and validated proposals; nothing changes until applied', async () => {
      const x = await task({ title: 'Overdue report', dueDate: '2026-10-26' });
      providers.ollama.script = {
        kind: 'reply',
        chunks: [
          JSON.stringify({
            summary: 'One overdue task.',
            changes: [
              { task: 'T1', dueDate: '2026-10-29', reason: 'Catch up' },
              { task: 'T9', dueDate: '2026-10-29' },
            ],
          }),
        ],
      };

      const res = await assist({ kind: 'week', ...local });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        summary: 'One overdue task.',
        proposedChanges: [
          { taskId: x.id, fromDueDate: '2026-10-26', toDueDate: '2026-10-29', reason: 'Catch up' },
        ],
        provider: 'ollama',
      });
      expect((await client.get(`/api/tasks/${x.id}`)).body.task.dueDate).toBe('2026-10-26');
      expect(providers.anthropic.calls).toHaveLength(0);
      // The model saw database facts with refs, not ids.
      expect(turnText(providers.ollama.calls[0].messages[0])).toContain('"ref":"T1"');
      expect(turnText(providers.ollama.calls[0].messages[0])).not.toContain(x.id);
    });

    it('withholds local-only memories from a cloud provider unless the user consents', async () => {
      await task({ title: 'Prepare kitchen renovation budget', dueDate: '2026-10-29' });
      await client.post('/api/memories', {
        content: 'Renovating the kitchen this autumn',
        category: 'context',
        scope: 'local_only',
      });
      providers.anthropic.script = {
        kind: 'reply',
        chunks: [JSON.stringify({ summary: 'ok', changes: [] })],
      };

      const withheld = await assist({ kind: 'briefing', ...cloud });
      expect(withheld.body).toMatchObject({ withheldLocalOnlyMemories: 1, usedMemories: [] });
      expect(providers.anthropic.calls.at(-1)!.system).not.toContain('Renovating the kitchen');

      const consented = await assist({ kind: 'briefing', ...cloud, allowLocalOnlyMemories: true });
      expect(consented.body.withheldLocalOnlyMemories).toBe(0);
      expect(providers.anthropic.calls.at(-1)!.system).toContain('Renovating the kitchen');

      // Consent is per request and never changes the memory itself.
      const memories = (await client.get('/api/memories')).body.memories as { scope: string }[];
      expect(memories[0].scope).toBe('local_only');
    });

    it('reports unavailable providers and malformed output without changing anything', async () => {
      providers.anthropic.statusValue = {
        state: 'disabled',
        reason: 'Anthropic is not enabled on this server.',
      };
      expect((await assist({ kind: 'briefing', ...cloud })).status).toBe(503);
      providers.ollama.script = { kind: 'reply', chunks: ['Here is my advice, no JSON'] };
      expect((await assist({ kind: 'briefing', ...local })).status).toBe(502);
      providers.ollama.script = { kind: 'fail', code: 'provider_unreachable' };
      expect((await assist({ kind: 'briefing', ...local })).status).toBe(503);
      expect(
        (await assist({ kind: 'briefing', provider: 'ollama', model: 'bad model!' })).status,
      ).toBe(400);
    });

    it('suggests tasks from a local-only conversation without creating them; confirmed ones are created', async () => {
      const conv = (
        await client.post('/api/conversations', {
          privacyMode: 'local_only',
          provider: 'ollama',
          model: 'llama3.2:test',
        })
      ).body.conversation.id as string;
      await client.post(`/api/conversations/${conv}/messages`, {
        content: 'I need to book flights and renew my passport',
        clientMessageId: crypto.randomUUID(),
      });
      providers.ollama.script = {
        kind: 'reply',
        chunks: [
          JSON.stringify({
            tasks: [
              { title: 'Book flights', priority: 'high', dueDate: '2026-11-02' },
              { title: 'Renew passport' },
            ],
          }),
        ],
      };

      const res = await client.post(`/api/conversations/${conv}/task-suggestions`);

      expect(res.status).toBe(200);
      const { suggestions } = taskSuggestionsResponseSchema.parse(res.body);
      expect(suggestions.map((x) => x.title)).toEqual(['Book flights', 'Renew passport']);
      expect(await t.prisma.task.count()).toBe(0);
      expect(providers.anthropic.calls).toHaveLength(0);

      const created = await client.post('/api/tasks/batch', {
        tasks: [suggestions[0]],
        sourceConversationId: conv,
      });
      expect(created.status).toBe(201);
      expect(created.body.tasks[0]).toMatchObject({
        title: 'Book flights',
        source: 'suggestion',
        sourceConversationId: conv,
        status: 'todo',
      });
      expect(await t.prisma.task.count()).toBe(1);
    });
  });
});
