import { notificationListSchema } from '@nova/shared';
import { ReminderScheduler } from '../src/planning/reminder-scheduler.js';
import { scriptedProviders } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  FixedClock,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/** No planning operation can read or change another user's data. */
describe('Planning isolation (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let clock: FixedClock;
  let providers: ReturnType<typeof scriptedProviders>;
  let alice: BrowserClient;
  let bob: BrowserClient;
  let a: {
    goal: string;
    task: string;
    reminder: string;
    notification: string;
    conversation: string;
  };

  beforeAll(async () => {
    clock = new FixedClock(new Date('2026-10-28T10:00:00Z'));
    providers = scriptedProviders();
    t = await createTestApp({ providers, clock });
  });

  beforeEach(async () => {
    await t.reset();
    providers.ollama.calls.length = 0;
    ({ client: alice } = await registerUser(t.app, { email: 'alice@example.com' }));
    ({ client: bob } = await registerUser(t.app, { email: 'bob@example.com' }));

    const goal = (await alice.post('/api/goals', { title: 'Alice goal' })).body.goal.id as string;
    const task = (
      await alice.post('/api/tasks', { title: 'Alice task', goalId: goal, dueDate: '2026-10-28' })
    ).body.task.id as string;
    const reminder = (
      await alice.post('/api/reminders', {
        title: 'Alice reminder',
        date: '2026-10-28',
        time: '11:00',
      })
    ).body.reminder.id as string;
    await t.app.get(ReminderScheduler).runOnce(new Date('2026-10-28T11:00:00Z'));
    const notification = notificationListSchema.parse((await alice.get('/api/notifications')).body)
      .notifications[0].id;
    const conversation = (
      await alice.post('/api/conversations', {
        privacyMode: 'local_only',
        provider: 'ollama',
        model: 'llama3.2:test',
      })
    ).body.conversation.id as string;
    await alice.post(`/api/conversations/${conversation}/messages`, {
      content: 'I must file taxes',
      clientMessageId: crypto.randomUUID(),
    });
    a = { goal, task, reminder, notification, conversation };
    providers.ollama.calls.length = 0;
  });

  afterAll(async () => {
    await t.close();
  });

  async function aliceUnchanged() {
    expect((await alice.get(`/api/goals/${a.goal}`)).body.goal).toMatchObject({
      title: 'Alice goal',
      status: 'active',
    });
    expect((await alice.get(`/api/tasks/${a.task}`)).body.task).toMatchObject({
      title: 'Alice task',
      status: 'todo',
      dueDate: '2026-10-28',
    });
    expect((await alice.get(`/api/reminders/${a.reminder}`)).body.reminder).toMatchObject({
      title: 'Alice reminder',
      status: 'active',
    });
    expect(notificationListSchema.parse((await alice.get('/api/notifications')).body).unread).toBe(
      1,
    );
  }

  it('lists and summarises only the caller’s data', async () => {
    expect((await bob.get('/api/goals')).body.goals).toEqual([]);
    for (const v of ['open', 'today', 'all'])
      expect((await bob.get(`/api/tasks?view=${v}`)).body.tasks).toEqual([]);
    expect((await bob.get('/api/reminders')).body.reminders).toEqual([]);
    expect((await bob.get('/api/notifications')).body).toEqual({ notifications: [], unread: 0 });
    const briefing = (await bob.get('/api/planning/briefing')).body;
    expect(briefing.counts.open).toBe(0);
    expect(JSON.stringify(briefing)).not.toContain('Alice');
    expect(JSON.stringify((await bob.get('/api/planning/week')).body)).not.toContain('Alice');
  });

  it.each([
    ['read goal', () => bob.get(`/api/goals/${a.goal}`)],
    ['edit goal', () => bob.patch(`/api/goals/${a.goal}`, { title: 'pwned', status: 'completed' })],
    ['delete goal', () => bob.delete(`/api/goals/${a.goal}?tasks=delete`)],
    ['read task', () => bob.get(`/api/tasks/${a.task}`)],
    ['edit task', () => bob.patch(`/api/tasks/${a.task}`, { status: 'done' })],
    ['delete task', () => bob.delete(`/api/tasks/${a.task}`)],
    ['read reminder', () => bob.get(`/api/reminders/${a.reminder}`)],
    ['edit reminder', () => bob.patch(`/api/reminders/${a.reminder}`, { title: 'pwned' })],
    ['snooze reminder', () => bob.post(`/api/reminders/${a.reminder}/snooze`, { minutes: 5 })],
    ['complete reminder', () => bob.post(`/api/reminders/${a.reminder}/complete`)],
    ['cancel reminder', () => bob.post(`/api/reminders/${a.reminder}/cancel`)],
    ['delete reminder', () => bob.delete(`/api/reminders/${a.reminder}`)],
    ['read notification', () => bob.post(`/api/notifications/${a.notification}/read`)],
    [
      'suggest tasks from conversation',
      () => bob.post(`/api/conversations/${a.conversation}/task-suggestions`),
    ],
  ])('cannot %s of another user (404)', async (_label, act) => {
    expect((await act()).status).toBe(404);
    await aliceUnchanged();
    expect(providers.ollama.calls).toHaveLength(0);
  });

  it('cannot link to, batch-create into, or re-plan another user’s goals, conversations and tasks', async () => {
    expect((await bob.post('/api/tasks', { title: 'x', goalId: a.goal })).status).toBe(400);
    const own = (await bob.post('/api/tasks', { title: 'Bob task' })).body.task.id as string;
    expect((await bob.patch(`/api/tasks/${own}`, { goalId: a.goal })).status).toBe(400);
    expect(
      (await bob.post('/api/tasks/batch', { tasks: [{ title: 'x', goalId: a.goal }] })).status,
    ).toBe(400);
    expect(
      (
        await bob.post('/api/tasks/batch', {
          tasks: [{ title: 'x' }],
          sourceConversationId: a.conversation,
        })
      ).status,
    ).toBe(404);

    const apply = await bob.post('/api/planning/apply', {
      changes: [{ taskId: a.task, expectedDueDate: '2026-10-28', dueDate: '2026-10-30' }],
    });
    expect(apply.body).toEqual({
      applied: [],
      conflicts: [{ taskId: a.task, reason: 'Task not found' }],
    });
    expect((await bob.post('/api/notifications/read-all')).status).toBe(204);
    await aliceUnchanged();
  });

  it('requires a session for every planning route', async () => {
    const { client: anon } = await registerUser(t.app);
    await anon.post('/api/auth/logout');
    for (const res of [
      await anon.get('/api/goals'),
      await anon.get('/api/tasks'),
      await anon.get('/api/reminders'),
      await anon.get('/api/notifications'),
      await anon.get('/api/planning/briefing'),
      await anon.get('/api/planning/week'),
      await anon.get('/api/planning/scheduler'),
      await anon.post('/api/tasks', { title: 'x' }),
    ]) {
      expect(res.status).toBe(401);
    }
  });

  describe('database constraints (if the API were bypassed)', () => {
    const idOf = async (email: string) =>
      (await t.prisma.user.findUniqueOrThrow({ where: { email } })).id;

    it('rejects a task linked to another user’s goal or conversation', async () => {
      const bobId = await idOf('bob@example.com');
      await expect(
        t.prisma.task.create({ data: { userId: bobId, title: 'x', goalId: a.goal } }),
      ).rejects.toThrow();
      await expect(
        t.prisma.task.create({
          data: {
            userId: bobId,
            title: 'x',
            source: 'suggestion',
            sourceConversationId: a.conversation,
          },
        }),
      ).rejects.toThrow();
    });

    it('rejects a notification for another user’s reminder', async () => {
      const bobId = await idOf('bob@example.com');
      await expect(
        t.prisma.notification.create({
          data: { userId: bobId, reminderId: a.reminder, occurrenceAt: new Date(), title: 'x' },
        }),
      ).rejects.toThrow();
    });

    it('enforces completion timestamps, reminder times and one notification per occurrence', async () => {
      const aliceId = await idOf('alice@example.com');
      await expect(
        t.prisma.task.create({ data: { userId: aliceId, title: 'x', status: 'done' } }),
      ).rejects.toThrow();
      await expect(
        t.prisma.reminder.create({
          data: {
            userId: aliceId,
            title: 'x',
            anchorDate: new Date('2026-10-28'),
            localTime: '25:00',
            timezone: 'UTC',
          },
        }),
      ).rejects.toThrow();
      const existing = await t.prisma.notification.findFirstOrThrow({
        where: { reminderId: a.reminder },
      });
      await expect(
        t.prisma.notification.create({
          data: {
            userId: aliceId,
            reminderId: a.reminder,
            occurrenceAt: existing.occurrenceAt,
            title: 'dup',
          },
        }),
      ).rejects.toThrow();
    });

    it('blocks deleting a goal that still has tasks, but cascades when the account is deleted', async () => {
      await expect(t.prisma.goal.delete({ where: { id: a.goal } })).rejects.toThrow();
      await t.prisma.user.delete({ where: { email: 'alice@example.com' } });
      expect(await t.prisma.task.count({ where: { id: a.task } })).toBe(0);
    });
  });
});
