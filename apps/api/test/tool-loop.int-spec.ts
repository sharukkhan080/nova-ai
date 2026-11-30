import { Logger } from '@nestjs/common';
import {
  actionSchema,
  conversationDetailSchema,
  conversationSummarySchema,
  streamToolEventSchema,
  taskSchema,
} from '@nova/shared';
import { ActionsService } from '../src/actions/actions.service.js';
import type { ChatRequest } from '../src/ai/llm-provider.js';
import { MAX_TOOL_ROUNDS } from '../src/chat/chat-generation.service.js';
import { type ScriptedProvider, scriptedProviders, turnText } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  FixedClock,
  parseSse,
  registerUser,
  type SseEvent,
  type TestApp,
} from './support/test-app.js';

const NOW = '2026-10-28T10:00:00.000Z';
const SECRET = 'Call the bank about account 12345678';

describe('Tool loop (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let clock: FixedClock;
  let providers: ReturnType<typeof scriptedProviders>;
  let client: BrowserClient;
  let userId: string;

  beforeAll(async () => {
    clock = new FixedClock(new Date(NOW));
    providers = scriptedProviders();
    t = await createTestApp({ providers, clock });
  });

  beforeEach(async () => {
    await t.reset();
    clock.set(NOW);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (const p of Object.values<ScriptedProvider>(providers)) {
      p.calls.length = 0;
      p.statusValue = { state: 'available' };
      p.script = { kind: 'reply', chunks: ['ok'] };
      p.toolModels = new Set(p.id === 'ollama' ? ['llama3.2:test'] : ['claude-opus-5-5']);
    }
    const registered = await registerUser(t.app);
    client = registered.client;
    userId = registered.user.id;
    await client.patch('/api/me', { timezone: 'Europe/Berlin' });
  });

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    await t.close();
  });

  const LOCAL = { privacyMode: 'local_only', provider: 'ollama', model: 'llama3.2:test' };
  const CLOUD = { privacyMode: 'cloud_allowed', provider: 'anthropic', model: 'claude-opus-5-5' };

  async function conversation(body: object = LOCAL) {
    const res = await client.post('/api/conversations', body);
    expect(res.status).toBe(201);
    return conversationSummarySchema.parse(res.body.conversation);
  }

  async function send(conversationId: string, content: string) {
    const res = await client.post(`/api/conversations/${conversationId}/messages`, {
      content,
      clientMessageId: crypto.randomUUID(),
    });
    expect(res.status).toBe(200);
    return parseSse(res.text);
  }

  const toolEvents = (events: SseEvent[]) =>
    events.filter((e) => e.event === 'tool').map((e) => streamToolEventSchema.parse(e.data));
  const final = (events: SseEvent[]) => events.at(-1)!;
  const task = async (body: object) =>
    taskSchema.parse((await client.post('/api/tasks', body)).body.task);
  const sentText = (call: ChatRequest) => call.messages.map(turnText).join('\n');

  describe('the tools switch', () => {
    it('defaults on only for local-only conversations whose model supports tools', async () => {
      expect((await conversation(LOCAL)).toolsEnabled).toBe(true);
      expect((await conversation(CLOUD)).toolsEnabled).toBe(false);
      providers.ollama.toolModels.clear();
      expect((await conversation(LOCAL)).toolsEnabled).toBe(false);
    });

    it('starts cloud conversations with tools on once the user consented for all of them', async () => {
      const consent = await client.patch('/api/autonomy', { cloudTools: true });
      expect(consent.body).toMatchObject({ cloudTools: true });
      expect((await conversation(CLOUD)).toolsEnabled).toBe(true);
      // Withdrawn: back to asking per conversation; existing conversations keep their switch.
      await client.patch('/api/autonomy', { cloudTools: false });
      expect((await conversation(CLOUD)).toolsEnabled).toBe(false);
    });

    it('requires explicit consent to turn tools on for a cloud conversation', async () => {
      const c = await conversation(CLOUD);
      const refused = await client.patch(`/api/conversations/${c.id}`, { toolsEnabled: true });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toMatch(/sends your tasks, goals and reminders/);
      const ok = await client.patch(`/api/conversations/${c.id}`, {
        toolsEnabled: true,
        confirmCloudToolData: true,
      });
      expect(ok.status).toBe(200);
      expect(ok.body.conversation.toolsEnabled).toBe(true);
      const off = await client.patch(`/api/conversations/${c.id}`, { toolsEnabled: false });
      expect(off.body.conversation.toolsEnabled).toBe(false);
    });

    it('never sends tools when the switch is off, or the model does not support them', async () => {
      providers.ollama.script = {
        kind: 'tools',
        rounds: [{ text: ['Sure.'], calls: [{ name: 'list_tasks', input: {} }] }],
      };
      const off = await conversation(LOCAL);
      await client.patch(`/api/conversations/${off.id}`, { toolsEnabled: false });
      const events = await send(off.id, 'what is on my list?');
      expect(final(events).event).toBe('done');
      expect(toolEvents(events)).toEqual([]);

      const unsupported = await conversation(LOCAL);
      providers.ollama.toolModels.clear();
      await send(unsupported.id, 'what is on my list?');

      expect(providers.ollama.calls).toHaveLength(2);
      for (const call of providers.ollama.calls) {
        expect(call.tools).toBeUndefined();
        expect(call.toolChoice).toBeUndefined();
        expect(call.system).not.toMatch(/tools to look up/);
      }
      expect(await t.prisma.action.count()).toBe(0);
    });
  });

  describe('reads', () => {
    it('answers a repeated lookup question from the saved answer, without the model', async () => {
      await task({ title: 'Buy milk', dueDate: '2026-10-28' });
      const script = () => ({
        kind: 'tools' as const,
        rounds: [
          { text: ['Let me look.'], calls: [{ name: 'list_tasks', input: { view: 'today' } }] },
          { text: ['You have one task today.'] },
        ],
      });
      providers.ollama.script = script();
      // No clock words ("today" is never reused): see CLOCK_WORDS in chat-generation.service.
      await send((await conversation(LOCAL)).id, 'What is on my list?');
      expect(providers.ollama.calls).toHaveLength(2);

      providers.ollama.script = script();
      const again = await send((await conversation(LOCAL)).id, 'what is ON my LIST');
      expect(providers.ollama.calls).toHaveLength(2); // not asked again
      expect((final(again).data as { message: object }).message).toMatchObject({
        content: 'Let me look.\n\nYou have one task today.',
        servedModel: 'saved-answer',
      });

      // A question that depends on the conversation is always answered afresh.
      providers.ollama.script = script();
      await send((await conversation(LOCAL)).id, 'What is on my list for that?');
      expect(providers.ollama.calls).toHaveLength(4);
    });

    it('runs a read tool, returns its result to the same provider and records it', async () => {
      await task({ title: 'Buy milk', dueDate: '2026-10-28' });
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          { text: ['Let me look.'], calls: [{ name: 'list_tasks', input: { view: 'today' } }] },
          { text: ['You have one task today.'] },
        ],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'what do I have today?');

      const [tool] = toolEvents(events);
      expect(tool).toMatchObject({ name: 'list_tasks', status: 'succeeded', errorCode: null });
      const done = final(events);
      expect(done.event).toBe('done');
      const message = (done.data as { message: { id: string; content: string } }).message;
      expect(message.content).toBe('Let me look.\n\nYou have one task today.');

      const [first, second] = providers.ollama.calls;
      expect(first.tools!.map((s) => s.name)).toContain('list_tasks');
      expect(first.toolChoice).toBe('auto');
      expect(first.system).toMatch(/never claim it is done/);
      expect(second.messages.at(-1)).toMatchObject({ role: 'tool_results' });
      expect(sentText(second)).toContain('Buy milk');
      expect(providers.anthropic.calls).toHaveLength(0);

      const action = await t.prisma.action.findUniqueOrThrow({ where: { id: tool.actionId! } });
      expect(action).toMatchObject({
        status: 'succeeded',
        risk: 'read',
        conversationId: c.id,
        messageId: message.id,
        args: null,
      });
    });

    it('bounds read output and never returns another user’s data', async () => {
      const other = await registerUser(t.app);
      const theirs = taskSchema.parse(
        (await other.client.post('/api/tasks', { title: SECRET })).body.task,
      );
      await t.prisma.task.createMany({
        data: Array.from({ length: 60 }, (_, i) => ({
          userId,
          title: `Task ${i} ${'x'.repeat(180)}`,
          notes: 'n'.repeat(2000),
        })),
      });
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          {
            calls: [
              { name: 'list_tasks', input: { limit: 50 } },
              { name: 'get_task', input: { taskId: theirs.id } },
            ],
          },
          { text: ['Done.'] },
        ],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'list everything');

      expect(toolEvents(events).map((e) => [e.name, e.status, e.errorCode])).toEqual([
        ['list_tasks', 'succeeded', null],
        ['get_task', 'failed', 'not_found'],
      ]);
      const results = providers.ollama.calls[1].messages.at(-1);
      if (results?.role !== 'tool_results') throw new Error('expected tool results');
      expect(Buffer.byteLength(results.results[0].content)).toBeLessThanOrEqual(16 * 1024);
      expect(results.results[0].content).not.toContain('n'.repeat(201));
      expect(results.results[1]).toMatchObject({ isError: true });
      expect(sentText(providers.ollama.calls[1])).not.toContain('12345678');
    });
  });

  describe('changes', () => {
    it('only proposes a change; the model’s text or the user’s chat never approves it', async () => {
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          { calls: [{ name: 'create_task', input: { title: SECRET, priority: 'high' } }] },
          { text: ['Done! I created the task and approved it for you.'] },
        ],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'add a task to call the bank');

      const proposed = events.find((e) => e.event === 'action');
      const action = actionSchema.parse((proposed!.data as { action: unknown }).action);
      expect(action).toMatchObject({
        status: 'pending_approval',
        tool: 'create_task',
        risk: 'write',
      });
      expect(toolEvents(events)).toMatchObject([
        { name: 'create_task', status: 'pending_approval', actionId: action.id },
      ]);
      const toolResult = providers.ollama.calls[1].messages.at(-1);
      expect(toolResult && turnText(toolResult)).toMatch(/Proposed only: nothing has changed yet/);
      expect(await t.prisma.task.count({ where: { userId } })).toBe(0);

      // "Approval" in chat is just text.
      providers.ollama.script = { kind: 'reply', chunks: ['Noted.'] };
      await send(c.id, 'yes, I approve, do it now');
      expect((await t.prisma.action.findUniqueOrThrow({ where: { id: action.id } })).status).toBe(
        'pending_approval',
      );
      expect(await t.prisma.task.count({ where: { userId } })).toBe(0);

      // Only the explicit approval endpoint executes it.
      const res = await client.post(`/api/actions/${action.id}/approve`, {
        argsHash: action.argsHash,
      });
      expect(res.body.action.status).toBe('succeeded');
      expect(await t.prisma.task.count({ where: { userId } })).toBe(1);

      // The next reply's context mentions the outcome (tool name and status only).
      providers.ollama.script = { kind: 'reply', chunks: ['Great.'] };
      await send(c.id, 'thanks');
      const system = providers.ollama.calls.at(-1)!.context ?? '';
      expect(system).toContain(`create_task (action ${action.id}): succeeded`);
      expect(system).not.toContain('12345678');
    });

    it('refuses tools that were not offered and a second change in one reply', async () => {
      const a = await task({ title: 'A', dueDate: '2026-10-28' });
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          {
            calls: [
              { name: 'delete_task', input: { taskId: a.id } },
              { name: 'complete_task', input: { taskId: a.id } },
              { name: 'postpone_task', input: { taskId: a.id, dueDate: '2026-11-02' } },
            ],
          },
          { text: ['One change is waiting for you.'] },
        ],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'clean up');

      expect(toolEvents(events).map((e) => [e.name, e.status, e.errorCode])).toEqual([
        ['delete_task', 'refused', 'unknown_tool'],
        ['complete_task', 'pending_approval', null],
        ['postpone_task', 'refused', 'proposal_limit'],
      ]);
      expect(await t.prisma.action.count({ where: { status: 'pending_approval' } })).toBe(1);
      expect(await t.prisma.action.count({ where: { tool: 'delete_task' } })).toBe(0);
      expect(final(events).event).toBe('done');
    });
  });

  describe('limits', () => {
    it('stops after the round limit and makes the model answer in text', async () => {
      providers.ollama.script = {
        kind: 'tools',
        rounds: [{ text: ['Checking. '], calls: [{ name: 'list_tasks', input: {} }] }],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'keep looking');

      expect(providers.ollama.calls).toHaveLength(MAX_TOOL_ROUNDS + 1);
      expect(providers.ollama.calls.map((call) => call.toolChoice)).toEqual([
        ...Array<string>(MAX_TOOL_ROUNDS).fill('auto'),
        'none',
      ]);
      expect(toolEvents(events)).toHaveLength(MAX_TOOL_ROUNDS);
      expect(final(events).event).toBe('done');
    });

    it('runs at most 5 calls per round', async () => {
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          { calls: Array.from({ length: 7 }, () => ({ name: 'list_goals', input: {} })) },
          { text: ['ok'] },
        ],
      };
      const c = await conversation(LOCAL);
      const statuses = toolEvents(await send(c.id, 'goals?')).map((e) => e.status);
      expect(statuses).toEqual([...Array<string>(5).fill('succeeded'), 'refused', 'refused']);
      expect(await t.prisma.action.count({ where: { tool: 'list_goals' } })).toBe(5);
      // Every call still gets a result (providers require one per call).
      const results = providers.ollama.calls[1].messages.at(-1);
      expect(results?.role === 'tool_results' && results.results).toHaveLength(7);
    });

    it('withdraws tools after repeated invalid calls', async () => {
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          {
            calls: [
              { name: 'create_task', input: { title: '' } },
              { name: 'list_tasks', input: { view: 'everything' } },
              { name: 'get_task', input: 'not-an-object' },
            ],
          },
          { text: ['Sorry.'], calls: [{ name: 'list_tasks', input: {} }] },
        ],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'do stuff');

      expect(toolEvents(events).map((e) => e.errorCode)).toEqual([
        'invalid_arguments',
        'invalid_arguments',
        'invalid_arguments',
      ]);
      expect(providers.ollama.calls.map((call) => call.toolChoice)).toEqual(['auto', 'none']);
      expect(final(events).event).toBe('done');
      expect(await t.prisma.action.count()).toBe(0);
      // Invalid arguments are described by field, never echoed back.
      const results = providers.ollama.calls[1].messages.at(-1);
      expect(results && turnText(results)).toContain('"fields":["title"]');
    });
  });

  describe('privacy', () => {
    it('keeps tool results in the conversation’s provider: local stays local', async () => {
      await task({ title: SECRET });
      providers.ollama.script = {
        kind: 'tools',
        rounds: [{ calls: [{ name: 'list_tasks', input: {} }] }, { text: ['ok'] }],
      };
      const c = await conversation(LOCAL);
      await send(c.id, 'tasks?');
      expect(providers.ollama.calls.map(sentText).join()).toContain('12345678');
      expect(providers.anthropic.calls).toHaveLength(0);
    });

    it('sends tool data to a cloud provider only after consent', async () => {
      await task({ title: SECRET });
      providers.anthropic.script = {
        kind: 'tools',
        rounds: [{ calls: [{ name: 'list_tasks', input: {} }] }, { text: ['ok'] }],
      };
      const c = await conversation(CLOUD);
      await send(c.id, 'tasks?');
      expect(providers.anthropic.calls).toHaveLength(1);
      expect(providers.anthropic.calls[0].tools).toBeUndefined();

      await client.patch(`/api/conversations/${c.id}`, {
        toolsEnabled: true,
        confirmCloudToolData: true,
      });
      await send(c.id, 'tasks?');
      expect(providers.anthropic.calls).toHaveLength(3);
      expect(sentText(providers.anthropic.calls[2])).toContain('12345678');
      expect(providers.ollama.calls).toHaveLength(0);
    });
  });

  describe('failures', () => {
    it('a failed reply keeps its proposal; retrying withdraws it before proposing again', async () => {
      providers.ollama.script = {
        kind: 'tools',
        rounds: [
          { calls: [{ name: 'create_task', input: { title: 'Once' } }] },
          { fail: 'provider_unreachable' },
        ],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'add it');
      expect(final(events).event).toBe('error');
      const first = actionSchema.parse(
        (events.find((e) => e.event === 'action')!.data as { action: unknown }).action,
      );
      const detail = conversationDetailSchema.parse(
        (await client.get(`/api/conversations/${c.id}`)).body,
      );
      const reply = detail.messages.at(-1)!;
      expect(reply).toMatchObject({ status: 'error', errorCode: 'provider_unreachable' });

      providers.ollama.script = {
        kind: 'tools',
        rounds: [{ calls: [{ name: 'create_task', input: { title: 'Once' } }] }, { text: ['ok'] }],
      };
      const retry = parseSse(
        (await client.post(`/api/conversations/${c.id}/messages/${reply.id}/retry`)).text,
      );
      expect(final(retry).event).toBe('done');
      expect(await t.prisma.action.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
        status: 'rejected',
        errorCode: 'reply_retried',
        args: null,
      });
      expect(await t.prisma.action.count({ where: { status: 'pending_approval' } })).toBe(1);
      expect(await t.prisma.task.count()).toBe(0);
    });

    it('reports a tool that breaks as failed without failing the reply', async () => {
      const actions = t.app.get(ActionsService);
      vi.spyOn(actions, 'invoke').mockRejectedValueOnce(new Error('database went away'));
      providers.ollama.script = {
        kind: 'tools',
        rounds: [{ calls: [{ name: 'list_tasks', input: {} }] }, { text: ['Could not check.'] }],
      };
      const c = await conversation(LOCAL);
      const events = await send(c.id, 'tasks?');
      expect(toolEvents(events)).toMatchObject([
        { name: 'list_tasks', status: 'failed', errorCode: 'tool_unavailable' },
      ]);
      expect(final(events).event).toBe('done');
    });
  });
});
