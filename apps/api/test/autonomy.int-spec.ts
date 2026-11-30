import { taskSchema } from '@nova/shared';
import { ActionsService } from '../src/actions/actions.service.js';
import {
  type BrowserClient,
  createTestApp,
  FixedClock,
  registerUser,
  type TestApp,
} from './support/test-app.js';

const NOW = '2026-10-27T09:00:00.000Z';

describe('Autonomy: automatic additive changes and Undo (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let clock: FixedClock;
  let actions: ActionsService;
  let client: BrowserClient;
  let userId: string;

  beforeAll(async () => {
    clock = new FixedClock(new Date(NOW));
    t = await createTestApp({ clock });
    actions = t.app.get(ActionsService);
  });

  beforeEach(async () => {
    await t.reset();
    clock.set(NOW);
    const registered = await registerUser(t.app, { autonomy: true });
    client = registered.client;
    userId = registered.user.id;
  });

  afterAll(() => t.close());

  const model = (tool: string, args: unknown) =>
    actions.invoke({ userId, actor: 'model' }, tool, args);
  const events = async (id: string) =>
    (await t.prisma.actionEvent.findMany({ where: { actionId: id }, orderBy: { at: 'asc' } })).map(
      (e) => `${e.type}:${e.actor}`,
    );

  it('is on by default, and a new task is applied at once, recorded as approved by the system', async () => {
    expect((await client.get('/api/autonomy')).body).toEqual({
      autoSaveMemories: true,
      autoCreatePlans: true,
      cloudTools: false,
    });
    const result = await model('create_task', { title: 'Book flights' });
    expect(result.kind).toBe('executed');
    expect(result.action).toMatchObject({ status: 'succeeded', autoApproved: true });
    const body = (await client.get('/api/tasks')).body as { tasks: unknown[] };
    const tasks = body.tasks.map((x) => taskSchema.parse(x));
    expect(tasks.map((x) => x.title)).toEqual(['Book flights']);
    expect(await events(result.action.id)).toEqual([
      'requested:model',
      'approved:system',
      'succeeded:system',
    ]);
  });

  it('Undo reverses it once; a manual approval or an old change cannot be undone', async () => {
    const result = await model('create_task', { title: 'Call the dentist' });
    const undone = await client.post(`/api/actions/${result.action.id}/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body.action.status).toBe('undone');
    expect((await client.get('/api/tasks')).body.tasks).toEqual([]);
    expect(await events(result.action.id)).toContain('undone:user');
    expect((await client.post(`/api/actions/${result.action.id}/undo`)).status).toBe(409);

    // Another user cannot undo it.
    const other = (await registerUser(t.app)).client;
    const mine = await model('create_reminder', {
      title: 'Stretch',
      date: '2026-10-28',
      time: '10:00',
    });
    expect((await other.post(`/api/actions/${mine.action.id}/undo`)).status).toBe(404);

    clock.set('2026-10-29T09:00:01.000Z');
    expect((await client.post(`/api/actions/${mine.action.id}/undo`)).status).toBe(409);
  });

  it('edits always wait for approval, and turning autonomy off makes new tasks wait too', async () => {
    const created = await model('create_task', { title: 'Write report' });
    const taskId = String(created.action.result?.['taskId']);
    const edit = await model('update_task', { taskId, priority: 'high' });
    expect(edit.kind).toBe('pending');

    const off = await client.patch('/api/autonomy', { autoCreatePlans: false });
    expect(off.body).toEqual({ autoSaveMemories: true, autoCreatePlans: false, cloudTools: false });
    expect((await model('create_task', { title: 'Plan the offsite' })).kind).toBe('pending');
    // Memories still follow their own setting.
    expect(
      (await model('remember', { content: 'Works at Acme Corp', category: 'fact' })).kind,
    ).toBe('executed');
  });

  it('the database still refuses any other change to a finished action', async () => {
    const result = await model('create_task', { title: 'Immutable' });
    await expect(
      t.prisma.action.update({ where: { id: result.action.id }, data: { status: 'failed' } }),
    ).rejects.toThrow();
    await expect(
      t.prisma.action.update({
        where: { id: result.action.id },
        data: { status: 'undone', errorCode: 'tampered' },
      }),
    ).rejects.toThrow();
  });
});
