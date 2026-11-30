import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { actionDetailSchema, actionSchema, type ActionView, taskSchema } from '@nova/shared';
import { ActionsService } from '../src/actions/actions.service.js';
import { ToolError } from '../src/actions/tool.js';
import { ToolRegistry } from '../src/actions/tool-registry.js';
import { TasksService } from '../src/planning/tasks.service.js';
import type { Db } from '../src/prisma/db.js';
import {
  type BrowserClient,
  createTestApp,
  FixedClock,
  registerUser,
  type TestApp,
} from './support/test-app.js';

// Wednesday 28 Oct 2026, 10:00 UTC (11:00 in Berlin).
const NOW = '2026-10-28T10:00:00.000Z';
const SECRET = 'Call the bank about account 12345678';

describe('Controlled actions (integration, real PostgreSQL)', () => {
  let t: TestApp;
  /** A second API instance on the same database (separate Nest app and connection pool). */
  let t2: TestApp;
  let clock: FixedClock;
  let actions: ActionsService;
  let actions2: ActionsService;
  let client: BrowserClient;
  let userId: string;

  beforeAll(async () => {
    clock = new FixedClock(new Date(NOW));
    t = await createTestApp({ clock });
    t2 = await createTestApp({ clock });
    actions = t.app.get(ActionsService);
    actions2 = t2.app.get(ActionsService);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await t.reset();
    clock.set(NOW);
    const registered = await registerUser(t.app);
    client = registered.client;
    userId = registered.user.id;
    expect((await client.patch('/api/me', { timezone: 'Europe/Berlin' })).status).toBe(200);
  });

  afterEach(async () => {
    // Invariant over everything a test did: arguments exist exactly while pending.
    const [row] = await t.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "actions" WHERE ("status" = 'pending_approval') <> ("args" IS NOT NULL)`;
    expect(Number(row.n)).toBe(0);
  });

  afterAll(async () => {
    await t2.close();
    await t.close();
  });

  const task = async (body: object) =>
    taskSchema.parse((await client.post('/api/tasks', body)).body.task);
  const propose = async (tool: string, args: unknown, extra: { conversationId?: string } = {}) => {
    const result = await actions.invoke({ userId, actor: 'model', ...extra }, tool, args);
    expect(result.kind).toBe('pending');
    return result.action;
  };
  const row = (id: string) => t.prisma.action.findUniqueOrThrow({ where: { id } });
  const eventTypes = async (id: string) =>
    (await t.prisma.actionEvent.findMany({ where: { actionId: id }, orderBy: { at: 'asc' } })).map(
      (e) => `${e.type}:${e.actor}`,
    );
  const taskCount = () => t.prisma.task.count({ where: { userId } });
  const conversation = (owner = userId) =>
    t.prisma.conversation.create({
      data: {
        userId: owner,
        title: 'Chat',
        privacyMode: 'local_only',
        provider: 'ollama',
        model: 'llama3.2',
      },
    });

  describe('reads', () => {
    it('run immediately and are recorded as finished actions without arguments', async () => {
      await task({ title: 'Read me', dueDate: '2026-10-28' });
      const result = await actions.invoke({ userId, actor: 'model' }, 'list_tasks', {
        view: 'today',
      });
      expect(result.kind).toBe('read');
      if (result.kind !== 'read') return;
      expect((result.output['tasks'] as { title: string }[]).map((x) => x.title)).toEqual([
        'Read me',
      ]);
      expect(result.action).toMatchObject({
        status: 'succeeded',
        risk: 'read',
        args: null,
        expiresAt: null,
      });
      expect(JSON.stringify(result.action)).not.toContain('Read me');
      expect(await eventTypes(result.action.id)).toEqual(['requested:model', 'succeeded:system']);
    });

    it('treat another user’s records as not found', async () => {
      const other = await registerUser(t.app);
      const theirs = taskSchema.parse(
        (await other.client.post('/api/tasks', { title: 'Theirs' })).body.task,
      );
      await expect(
        actions.invoke({ userId, actor: 'model' }, 'get_task', { taskId: theirs.id }),
      ).rejects.toMatchObject({
        code: 'not_found',
      });
    });
  });

  describe('proposals', () => {
    it('record a pending action with validated args and a 10-minute window; nothing changes yet', async () => {
      const action = await propose('create_task', {
        title: SECRET,
        notes: SECRET,
        priority: 'high',
      });
      expect(actionSchema.parse(action)).toMatchObject({
        status: 'pending_approval',
        risk: 'write',
        args: { title: SECRET, notes: SECRET, priority: 'high' },
        effects: { kind: 'create_task', fields: ['notes', 'priority', 'title'], priority: 'high' },
        expiresAt: '2026-10-28T10:10:00.000Z',
      });
      expect(action.argsHash).toMatch(/^[0-9a-f]{64}$/);
      expect(await taskCount()).toBe(0);
      expect(await eventTypes(action.id)).toEqual(['requested:model']);
    });

    it('reject unknown tools and invalid arguments without recording anything', async () => {
      await expect(
        actions.invoke({ userId, actor: 'model' }, 'delete_task', {}),
      ).rejects.toBeInstanceOf(ToolError);
      await expect(
        actions.invoke({ userId, actor: 'model' }, 'create_task', { title: SECRET, userId }),
      ).rejects.toMatchObject({ code: 'invalid_arguments' });
      expect(await t.prisma.action.count()).toBe(0);
    });

    it('refuse other users’ tasks, goals, reminders and conversations', async () => {
      const other = await registerUser(t.app);
      const theirTask = taskSchema.parse(
        (await other.client.post('/api/tasks', { title: 'Theirs' })).body.task,
      );
      const theirGoal = (await other.client.post('/api/goals', { title: 'Their goal' })).body
        .goal as { id: string };
      const theirReminder = (
        await other.client.post('/api/reminders', {
          title: 'Theirs',
          date: '2026-10-30',
          time: '09:00',
        })
      ).body.reminder as { id: string };
      const attempts: [string, object][] = [
        ['update_task', { taskId: theirTask.id, title: 'Mine now' }],
        ['complete_task', { taskId: theirTask.id }],
        ['postpone_task', { taskId: theirTask.id, dueDate: '2026-11-02' }],
        ['create_task', { title: 'x', goalId: theirGoal.id }],
        ['snooze_reminder', { reminderId: theirReminder.id, minutes: 10 }],
        ['update_reminder', { reminderId: theirReminder.id, time: '10:00' }],
        [
          'apply_week_plan',
          { changes: [{ taskId: theirTask.id, expectedDueDate: null, dueDate: '2026-11-02' }] },
        ],
      ];
      for (const [tool, args] of attempts) {
        await expect(actions.invoke({ userId, actor: 'model' }, tool, args)).rejects.toMatchObject({
          code: 'not_found',
        });
      }
      const theirConversation = await conversation(other.user.id);
      await expect(
        actions.invoke(
          { userId, actor: 'model', conversationId: theirConversation.id },
          'create_task',
          { title: 'x' },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(await t.prisma.action.count()).toBe(0);
    });
  });

  describe('approval', () => {
    it('executes once over HTTP (session + CSRF), clears args and records approved + succeeded', async () => {
      const action = await propose('create_task', {
        title: SECRET,
        notes: SECRET,
        dueDate: '2026-10-30',
      });

      // With the session cookie but without the CSRF header, the request is refused.
      const noCsrf = await client.agent
        .post(`/api/actions/${action.id}/approve`)
        .set('Origin', 'http://localhost:4200')
        .send({ argsHash: action.argsHash });
      expect(noCsrf.status).toBe(403);
      const anonymous = await fetch(`${t.baseUrl}/api/actions/${action.id}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:4200' },
        body: JSON.stringify({ argsHash: action.argsHash }),
      });
      expect([401, 403]).toContain(anonymous.status);

      const wrongHash = await client.post(`/api/actions/${action.id}/approve`, {
        argsHash: 'f'.repeat(64),
      });
      expect(wrongHash.status).toBe(409);
      expect((await row(action.id)).status).toBe('pending_approval');

      const res = await client.post(`/api/actions/${action.id}/approve`, {
        argsHash: action.argsHash,
      });
      expect(res.status).toBe(200);
      const approved = actionSchema.parse(res.body.action);
      expect(approved).toMatchObject({
        status: 'succeeded',
        args: null,
        decidedAt: NOW,
        executedAt: NOW,
      });
      const created = await t.prisma.task.findFirstOrThrow({ where: { userId } });
      expect(approved.result).toEqual({ taskId: created.id });
      expect(created).toMatchObject({ title: SECRET, notes: SECRET });
      expect(await eventTypes(action.id)).toEqual([
        'requested:model',
        'approved:user',
        'succeeded:system',
      ]);

      const again = await client.post(`/api/actions/${action.id}/approve`, {
        argsHash: action.argsHash,
      });
      expect(again.status).toBe(409);
      expect(await taskCount()).toBe(1);

      const detail = actionDetailSchema.parse((await client.get(`/api/actions/${action.id}`)).body);
      expect(detail.events.map((e) => e.type)).toEqual(['requested', 'approved', 'succeeded']);
    });

    it('is invisible to other users (404 for get, approve and reject)', async () => {
      const action = await propose('create_task', { title: 'Mine' });
      const other = await registerUser(t.app);
      expect((await other.client.get(`/api/actions/${action.id}`)).status).toBe(404);
      expect(
        (
          await other.client.post(`/api/actions/${action.id}/approve`, {
            argsHash: action.argsHash,
          })
        ).status,
      ).toBe(404);
      expect((await other.client.post(`/api/actions/${action.id}/reject`)).status).toBe(404);
      expect((await other.client.get('/api/actions')).body.actions).toEqual([]);
      expect((await row(action.id)).status).toBe('pending_approval');
    });

    it('executes exactly once under 10 concurrent approvals across two app instances', async () => {
      const action = await propose('create_task', { title: 'Once' });
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          (i % 2 ? actions2 : actions).approve(userId, action.id, action.argsHash),
        ),
      );
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected.every((r) => r.reason instanceof ConflictException)).toBe(true);
      expect(await taskCount()).toBe(1);
      expect(await eventTypes(action.id)).toEqual([
        'requested:model',
        'approved:user',
        'succeeded:system',
      ]);
    });

    it('rolls back everything on a temporary failure; the action stays pending and a retry succeeds', async () => {
      const action = await propose('create_task', { title: 'Retry me' });
      const tasks = t.app.get(TasksService);
      const original = tasks.createIn.bind(tasks);
      vi.spyOn(tasks, 'createIn').mockImplementationOnce(async (db, uid, input) => {
        await original(db, uid, input); // the write happens inside the transaction…
        throw new Error('connection reset'); // …and then the transaction fails
      });

      await expect(actions.approve(userId, action.id, action.argsHash)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(await taskCount()).toBe(0);
      const pending = await row(action.id);
      expect(pending).toMatchObject({
        status: 'pending_approval',
        decidedAt: null,
        executedAt: null,
      });
      expect(pending.args).toEqual({ title: 'Retry me' });
      expect(await eventTypes(action.id)).toEqual(['requested:model', 'attempt_failed:system']);

      const done = await actions.approve(userId, action.id, action.argsHash);
      expect(done.status).toBe('succeeded');
      expect(await taskCount()).toBe(1);
      expect(await eventTypes(action.id)).toEqual([
        'requested:model',
        'attempt_failed:system',
        'approved:user',
        'succeeded:system',
      ]);
    });

    it('treats a database statement timeout as temporary', async () => {
      const action = await propose('create_task', { title: 'Slow' });
      const tasks = t.app.get(TasksService);
      vi.spyOn(tasks, 'createIn').mockImplementationOnce(async (db: Db) => {
        await db.$queryRaw`SELECT pg_sleep(10)`;
        throw new Error('unreachable');
      });
      await expect(actions.approve(userId, action.id, action.argsHash)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect((await row(action.id)).status).toBe('pending_approval');
      expect(await taskCount()).toBe(0);
      const events = await t.prisma.actionEvent.findMany({
        where: { actionId: action.id, type: 'attempt_failed' },
      });
      expect(events).toHaveLength(1);
      expect(['timeout', 'temporary']).toContain((events[0].detail as { code: string }).code);
    }, 20_000);

    it('fails permanently when the record changed after the proposal (stale snapshot)', async () => {
      const original = await task({ title: 'Original', dueDate: '2026-10-29' });
      const action = await propose('postpone_task', { taskId: original.id, dueDate: '2026-11-03' });
      expect(action.effects).toEqual({
        kind: 'postpone_task',
        taskId: original.id,
        fromDueDate: '2026-10-29',
        toDueDate: '2026-11-03',
      });
      expect(
        (await client.patch(`/api/tasks/${original.id}`, { title: 'Edited by me' })).status,
      ).toBe(200);

      const failed = await actions.approve(userId, action.id, action.argsHash);
      expect(failed).toMatchObject({
        status: 'failed',
        errorCode: 'stale_resource',
        args: null,
        executedAt: null,
      });
      expect(await eventTypes(action.id)).toEqual([
        'requested:model',
        'approved:user',
        'failed:system',
      ]);
      const unchanged = await t.prisma.task.findUniqueOrThrow({ where: { id: original.id } });
      expect(unchanged.title).toBe('Edited by me');
      await expect(actions.approve(userId, action.id, action.argsHash)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('fails permanently when the tool changed since the proposal', async () => {
      const action = await propose('create_task', { title: 'Versioned' });
      const tool = t.app.get(ToolRegistry).get('create_task');
      const version = tool.version;
      tool.version = version + 1;
      try {
        expect(await actions.approve(userId, action.id, action.argsHash)).toMatchObject({
          status: 'failed',
          errorCode: 'tool_unavailable',
        });
      } finally {
        tool.version = version;
      }
      expect(await taskCount()).toBe(0);
    });

    it('applies the other write tools', async () => {
      const a = await task({ title: 'A', dueDate: '2026-10-28' });
      const b = await task({ title: 'B', dueDate: '2026-10-29' });
      const approve = async (tool: string, args: object) => {
        const action = await propose(tool, args);
        return actions.approve(userId, action.id, action.argsHash);
      };

      expect(await approve('postpone_task', { taskId: a.id, dueDate: '2026-10-31' })).toMatchObject(
        { status: 'succeeded' },
      );
      expect(await approve('update_task', { taskId: a.id, priority: 'high' })).toMatchObject({
        status: 'succeeded',
      });
      expect(await approve('complete_task', { taskId: b.id })).toMatchObject({
        status: 'succeeded',
      });
      expect(await t.prisma.task.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({
        priority: 'high',
      });
      expect((await t.prisma.task.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('done');
      await expect(propose('complete_task', { taskId: b.id })).rejects.toMatchObject({
        code: 'precondition_failed',
      });

      const reminder = await approve('create_reminder', {
        title: 'Stretch',
        date: '2026-10-29',
        time: '09:00',
      });
      const reminderId = (reminder.result as { reminderId: string }).reminderId;
      expect(reminder.result).toEqual({ reminderId, nextDueAt: '2026-10-29T08:00:00.000Z' });
      expect(await approve('snooze_reminder', { reminderId, minutes: 30 })).toMatchObject({
        status: 'succeeded',
        result: { reminderId, nextDueAt: '2026-10-28T10:30:00.000Z' },
      });
      expect(await approve('update_reminder', { reminderId, time: '10:00' })).toMatchObject({
        status: 'succeeded',
      });
    });

    it('applies a bulk week plan atomically and refuses a stale one', async () => {
      const a = await task({ title: 'A', dueDate: '2026-10-28' });
      const b = await task({ title: 'B', dueDate: '2026-10-29' });
      const changes = [
        { taskId: a.id, expectedDueDate: '2026-10-28', dueDate: '2026-10-30' },
        { taskId: b.id, expectedDueDate: '2026-10-29', dueDate: '2026-11-02' },
      ];
      const plan = await propose('apply_week_plan', { changes });
      expect(plan.risk).toBe('bulk');
      expect(plan.effects).toEqual({
        kind: 'apply_week_plan',
        changes: changes.map((c) => ({ taskId: c.taskId, from: c.expectedDueDate, to: c.dueDate })),
      });
      expect(await actions.approve(userId, plan.id, plan.argsHash)).toMatchObject({
        status: 'succeeded',
        result: { applied: [a.id, b.id], conflicts: [] },
      });

      const stale = await propose('apply_week_plan', {
        changes: [{ taskId: a.id, expectedDueDate: '2026-10-30', dueDate: '2026-11-04' }],
      });
      await client.patch(`/api/tasks/${a.id}`, { dueDate: '2026-11-05' });
      expect(await actions.approve(userId, stale.id, stale.argsHash)).toMatchObject({
        status: 'failed',
        errorCode: 'stale_resource',
      });
      expect(fromDb((await t.prisma.task.findUniqueOrThrow({ where: { id: a.id } })).dueDate)).toBe(
        '2026-11-05',
      );
    });
  });

  describe('rejection and expiry', () => {
    it('rejection never executes and is final', async () => {
      const action = await propose('create_task', { title: 'No thanks' });
      const res = await client.post(`/api/actions/${action.id}/reject`);
      expect(res.status).toBe(200);
      expect(res.body.action).toMatchObject({ status: 'rejected', args: null, decidedAt: NOW });
      expect((await client.post(`/api/actions/${action.id}/reject`)).status).toBe(409);
      expect(
        (await client.post(`/api/actions/${action.id}/approve`, { argsHash: action.argsHash }))
          .status,
      ).toBe(409);
      expect(await taskCount()).toBe(0);
      expect(await eventTypes(action.id)).toEqual(['requested:model', 'rejected:user']);
    });

    it('an approval after the window fails and marks the action expired', async () => {
      const action = await propose('create_task', { title: 'Too late' });
      clock.set('2026-10-28T10:10:00.000Z'); // exactly at expiry: no longer approvable
      const res = await client.post(`/api/actions/${action.id}/approve`, {
        argsHash: action.argsHash,
      });
      expect(res.status).toBe(409);
      expect(await row(action.id)).toMatchObject({ status: 'expired', args: null });
      expect(await eventTypes(action.id)).toEqual(['requested:model', 'expired:system']);
      expect(await taskCount()).toBe(0);
    });

    it('the sweep expires only overdue actions, once', async () => {
      const old = await propose('create_task', { title: 'Old' });
      clock.set('2026-10-28T10:05:00.000Z');
      const recent = await propose('create_task', { title: 'Recent' });
      clock.set('2026-10-28T10:11:00.000Z');
      expect(
        await Promise.all([actions.expireDue(), actions2.expireDue()]).then((n) => n[0] + n[1]),
      ).toBe(1);
      expect(await actions.expireDue()).toBe(0);
      expect((await row(old.id)).status).toBe('expired');
      expect((await row(recent.id)).status).toBe('pending_approval');
      expect(await eventTypes(old.id)).toEqual(['requested:model', 'expired:system']);
    });

    it('an approval racing the sweep has exactly one outcome', async () => {
      for (let i = 0; i < 5; i++) {
        const action = await propose('create_task', { title: `Race ${i}` });
        const [approval] = await Promise.allSettled([
          actions2.approve(userId, action.id, action.argsHash),
          actions.expireDue(new Date('2026-10-28T10:20:00.000Z')),
        ]);
        const final = await row(action.id);
        const events = await eventTypes(action.id);
        if (approval.status === 'fulfilled') {
          expect(final.status).toBe('succeeded');
          expect(events).toEqual(['requested:model', 'approved:user', 'succeeded:system']);
        } else {
          expect(final.status).toBe('expired');
          expect(events).toEqual(['requested:model', 'expired:system']);
        }
      }
      const succeeded = await t.prisma.action.count({ where: { status: 'succeeded' } });
      expect(await taskCount()).toBe(succeeded);
    });
  });

  describe('conversation deletion', () => {
    it('rejects pending actions (keeping the audit) and leaves finished ones alone', async () => {
      const chat = await conversation();
      const pending = await propose(
        'create_task',
        { title: 'Pending' },
        { conversationId: chat.id },
      );
      const done = await propose('create_task', { title: 'Done' }, { conversationId: chat.id });
      await actions.approve(userId, done.id, done.argsHash);

      expect((await client.delete(`/api/conversations/${chat.id}`)).status).toBe(204);
      expect(await row(pending.id)).toMatchObject({
        status: 'rejected',
        errorCode: 'conversation_deleted',
        args: null,
        conversationId: chat.id,
      });
      expect(await eventTypes(pending.id)).toEqual(['requested:model', 'rejected:system']);
      expect((await row(done.id)).status).toBe('succeeded');
      expect(
        (await client.post(`/api/actions/${pending.id}/approve`, { argsHash: pending.argsHash }))
          .status,
      ).toBe(409);
      await expect(
        actions.invoke({ userId, actor: 'model', conversationId: chat.id }, 'create_task', {
          title: 'x',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(await taskCount()).toBe(1);
    });

    it('racing an approval has exactly one outcome', async () => {
      for (let i = 0; i < 5; i++) {
        const chat = await conversation();
        const action = await propose(
          'create_task',
          { title: `Race ${i}` },
          { conversationId: chat.id },
        );
        const [approval, deletion] = await Promise.allSettled([
          actions2.approve(userId, action.id, action.argsHash),
          client.delete(`/api/conversations/${chat.id}`),
        ]);
        expect(deletion.status === 'fulfilled' && deletion.value.status).toBe(204);
        const final = await row(action.id);
        if (approval.status === 'fulfilled') {
          expect(final.status).toBe('succeeded');
          expect(await eventTypes(action.id)).toEqual([
            'requested:model',
            'approved:user',
            'succeeded:system',
          ]);
        } else {
          expect(final).toMatchObject({ status: 'rejected', errorCode: 'conversation_deleted' });
          expect(await eventTypes(action.id)).toEqual(['requested:model', 'rejected:system']);
        }
      }
      expect(await taskCount()).toBe(
        await t.prisma.action.count({ where: { status: 'succeeded' } }),
      );
    });
  });

  describe('database guarantees', () => {
    const sqlError = async (query: Promise<unknown>) => {
      try {
        await query;
      } catch (error) {
        return String((error as Error).message);
      }
      throw new Error('expected the database to refuse');
    };

    it('enforces args-only-while-pending and other CHECK constraints', async () => {
      const insert = (
        status: string,
        args: string | null,
        risk = 'write',
        expires: string | null = NOW,
      ) =>
        t.prisma.$executeRawUnsafe(
          `INSERT INTO "actions" ("id","user_id","tool","tool_version","risk","status","args","args_hash","effects","expires_at")
           VALUES (gen_random_uuid(), $1::uuid, 'create_task', 1, $2::action_risk, $3::action_status, $4::jsonb, $5, '{}', $6::timestamptz)`,
          userId,
          risk,
          status,
          args,
          'a'.repeat(64),
          expires,
        );
      expect(await sqlError(insert('pending_approval', null))).toMatch(
        /actions_args_only_while_pending_chk/,
      );
      expect(await sqlError(insert('succeeded', '{"title":"x"}'))).toMatch(
        /actions_args_only_while_pending_chk/,
      );
      expect(await sqlError(insert('pending_approval', '{}', 'read'))).toMatch(
        /actions_pending_risk_chk/,
      );
      expect(await sqlError(insert('pending_approval', '{}', 'write', null))).toMatch(
        /actions_pending_expiry_chk/,
      );
    });

    it('refuses changes to the approved content and to finished actions', async () => {
      const action = await propose('create_task', { title: 'Guarded' });
      const update = (set: string) =>
        t.prisma.$executeRawUnsafe(`UPDATE "actions" SET ${set} WHERE "id" = $1::uuid`, action.id);
      // A pending action cannot be edited in place (e.g. extending its window or swapping its args)…
      expect(await sqlError(update(`"expires_at" = now() + interval '1 day'`))).toMatch(
        /can only be finished/,
      );
      expect(await sqlError(update(`"args" = '{"title":"swapped"}'`))).toMatch(
        /can only be finished/,
      );
      // …and finishing it cannot alter what was approved.
      const finish = `"status" = 'rejected', "args" = NULL`;
      expect(await sqlError(update(`${finish}, "args_hash" = '${'b'.repeat(64)}'`))).toMatch(
        /immutable/,
      );
      expect(await sqlError(update(`${finish}, "effects" = '{}'`))).toMatch(/immutable/);
      expect(await sqlError(update(`${finish}, "tool" = 'complete_task'`))).toMatch(/immutable/);

      await actions.reject(userId, action.id);
      expect(
        await sqlError(update(`"status" = 'pending_approval', "args" = '{"title":"again"}'`)),
      ).toMatch(/finished and cannot change/);
      expect(await sqlError(update(`"result" = '{}'`))).toMatch(/finished and cannot change/);
    });

    it('keeps the audit append-only while still accepting new attempt_failed events', async () => {
      const action = await propose('create_task', { title: 'Audited' });
      expect(
        await sqlError(t.prisma.$executeRaw`UPDATE "action_events" SET "detail" = '{"x":1}'`),
      ).toMatch(/append-only|not allowed|cannot/i);
      expect(await sqlError(t.prisma.$executeRaw`DELETE FROM "action_events"`)).toMatch(
        /append-only|not allowed|cannot/i,
      );
      expect(
        await sqlError(t.prisma.$executeRaw`DELETE FROM "actions" WHERE "id" = ${action.id}::uuid`),
      ).toMatch(/append-only|not allowed|cannot/i);
      await t.prisma.actionEvent.create({
        data: {
          actionId: action.id,
          userId,
          type: 'attempt_failed',
          actor: 'system',
          detail: { code: 'temporary' },
          at: new Date('2026-10-28T10:00:01.000Z'),
        },
      });
      expect(await eventTypes(action.id)).toEqual(['requested:model', 'attempt_failed:system']);
      // The action itself is untouched and still approvable.
      expect((await actions.approve(userId, action.id, action.argsHash)).status).toBe('succeeded');
    });

    it('refuses an action tied to another user’s conversation', async () => {
      const other = await registerUser(t.app);
      const theirs = await conversation(other.user.id);
      expect(
        await sqlError(
          t.prisma.action.create({
            data: {
              userId,
              conversationId: theirs.id,
              tool: 'list_tasks',
              toolVersion: 1,
              risk: 'read',
              status: 'succeeded',
              argsHash: 'a'.repeat(64),
              effects: {},
            },
          }),
        ),
      ).toMatch(/Foreign key constraint/);
      expect(
        await sqlError(
          t.prisma
            .$executeRaw`INSERT INTO "actions" ("id","user_id","conversation_id","tool","tool_version","risk","status","args_hash","effects")
            VALUES (gen_random_uuid(), ${userId}::uuid, ${theirs.id}::uuid, 'list_tasks', 1, 'read', 'succeeded', ${'a'.repeat(64)}, '{}')`,
        ),
      ).toMatch(/conversation does not belong to the action owner/);
    });

    it('account deletion cascades through actions and their audit', async () => {
      const chat = await conversation();
      const action = await propose('create_task', { title: 'Mine' }, { conversationId: chat.id });
      await actions.approve(userId, action.id, action.argsHash);
      await propose('create_task', { title: 'Pending' });
      await actions.invoke({ userId, actor: 'model' }, 'list_tasks', {});
      const other = await registerUser(t.app);
      const kept = await actions.invoke({ userId: other.user.id, actor: 'model' }, 'create_task', {
        title: 'Kept',
      });

      await t.prisma.$executeRaw`DELETE FROM "users" WHERE "id" = ${userId}::uuid`;
      expect(await t.prisma.action.count({ where: { userId } })).toBe(0);
      expect(await t.prisma.actionEvent.count({ where: { userId } })).toBe(0);
      expect(await t.prisma.action.count({ where: { id: kept.action.id } })).toBe(1);
      expect(await t.prisma.actionEvent.count({ where: { actionId: kept.action.id } })).toBe(1);
    });
  });

  it('never stores task text outside pending args (audit redaction)', async () => {
    const chat = await conversation();
    const target = await task({ title: SECRET, notes: SECRET, dueDate: '2026-10-29' });
    const ids: string[] = [];
    const run = async (tool: string, args: object) => {
      const action = await propose(tool, args, { conversationId: chat.id });
      ids.push(action.id);
      return actions.approve(userId, action.id, action.argsHash);
    };
    await run('create_task', { title: SECRET, notes: SECRET });
    await run('update_task', { taskId: target.id, notes: `${SECRET} (more)` });
    await run('create_reminder', {
      title: SECRET,
      notes: SECRET,
      date: '2026-10-30',
      time: '08:00',
    });
    await actions.invoke({ userId, actor: 'model' }, 'get_task', { taskId: target.id });
    const rejected = await propose('create_task', { title: SECRET });
    await actions.reject(userId, rejected.id);

    const [dump] = await t.prisma.$queryRaw<{ text: string }[]>`
      SELECT coalesce(string_agg(row_to_json(a)::text, ''), '') ||
             coalesce((SELECT string_agg(row_to_json(e)::text, '') FROM "action_events" e), '') AS text
      FROM "actions" a`;
    expect(dump.text).not.toContain('bank');
    expect(dump.text).not.toContain('12345678');
    const list = (await client.get('/api/actions')).body as { actions: ActionView[] };
    expect(list.actions.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(list)).not.toContain('bank');
  });

  it('lists the tool catalogue for signed-in users only', async () => {
    const res = await client.get('/api/tools');
    expect(res.status).toBe(200);
    const names = (res.body.tools as { name: string }[]).map((tool) => tool.name);
    // 15 planning tools, calendar, history search, open website and remember.
    expect(names).toHaveLength(19);
    expect(names).toEqual(
      expect.arrayContaining(['get_calendar_events', 'search_history', 'open_website', 'remember']),
    );
    expect((await fetch(`${t.baseUrl}/api/tools`)).status).toBe(401);
  });
});

function fromDb(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}
