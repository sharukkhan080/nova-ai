import { Logger } from '@nestjs/common';
import {
  apiErrorSchema,
  type ChatMessage,
  conversationDetailSchema,
  conversationListSchema,
  MESSAGE_MAX_LENGTH,
} from '@nova/shared';
import { type ScriptedProvider, scriptedProviders } from './support/scripted-provider.js';
import { eventually, openStream } from './support/streaming.js';
import {
  type BrowserClient,
  createTestApp,
  parseSse,
  registerUser,
  type SseEvent,
  type TestApp,
} from './support/test-app.js';

const send = (
  client: BrowserClient,
  conversationId: string,
  content: string,
  clientMessageId = crypto.randomUUID(),
) => client.post(`/api/conversations/${conversationId}/messages`, { content, clientMessageId });

const events = (res: { text: string }) => parseSse(res.text);
const names = (list: SseEvent[]) => list.map((e) => e.event);

describe('Chat (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let providers: ReturnType<typeof scriptedProviders>;
  let client: BrowserClient;

  beforeAll(async () => {
    providers = scriptedProviders();
    t = await createTestApp({ providers });
  });

  beforeEach(async () => {
    await t.reset();
    for (const p of Object.values<ScriptedProvider>(providers)) {
      p.calls.length = 0;
      p.statusValue = { state: 'available' };
      p.script = { kind: 'reply', chunks: ['Hello', ', ', 'world'] };
    }
    ({ client } = await registerUser(t.app));
  });

  afterAll(async () => {
    await t.close();
  });

  async function createConversation(
    body: object = {
      privacyMode: 'cloud_allowed',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    },
  ) {
    const res = await client.post('/api/conversations', body);
    expect(res.status).toBe(201);
    return (res.body as { conversation: { id: string } }).conversation.id;
  }

  async function detail(id: string) {
    return conversationDetailSchema.parse((await client.get(`/api/conversations/${id}`)).body);
  }

  describe('conversations', () => {
    it('creates, lists, renames, switches model and deletes', async () => {
      const id = await createConversation();
      const local = await createConversation({
        privacyMode: 'local_only',
        provider: 'ollama',
        model: 'llama3.2:test',
      });

      const list = conversationListSchema.parse(
        (await client.get('/api/conversations')).body,
      ).conversations;
      expect(list.map((c) => c.id).sort()).toEqual([id, local].sort());
      expect(list.find((c) => c.id === local)).toMatchObject({
        privacyMode: 'local_only',
        provider: 'ollama',
      });

      const renamed = await client.patch(`/api/conversations/${id}`, {
        title: 'Trip plan',
        provider: 'ollama',
        model: 'llama3.2:test',
      });
      expect(renamed.status).toBe(200);
      expect(renamed.body.conversation).toMatchObject({
        title: 'Trip plan',
        provider: 'ollama',
        privacyMode: 'cloud_allowed',
      });

      expect((await client.delete(`/api/conversations/${id}`)).status).toBe(204);
      expect((await client.get(`/api/conversations/${id}`)).status).toBe(404);
    });

    it.each([
      [
        'an unknown model',
        { privacyMode: 'cloud_allowed', provider: 'anthropic', model: 'claude-unknown' },
      ],
      ['an unknown provider', { privacyMode: 'cloud_allowed', provider: 'openai', model: 'x' }],
      [
        'a malformed model id',
        { privacyMode: 'cloud_allowed', provider: 'anthropic', model: 'bad model!' },
      ],
      [
        'an unknown field',
        {
          privacyMode: 'cloud_allowed',
          provider: 'anthropic',
          model: 'claude-opus-5-5',
          userId: 'x',
        },
      ],
    ])('rejects %s with 400', async (_label, body) => {
      expect((await client.post('/api/conversations', body)).status).toBe(400);
      expect(await t.prisma.conversation.count()).toBe(0);
    });

    it('does not allow changing the privacy mode after creation', async () => {
      const id = await createConversation({
        privacyMode: 'local_only',
        provider: 'ollama',
        model: 'llama3.2:test',
      });
      const res = await client.patch(`/api/conversations/${id}`, { privacyMode: 'cloud_allowed' });
      expect(res.status).toBe(400);
      expect((await detail(id)).conversation.privacyMode).toBe('local_only');
    });
  });

  describe('streaming a reply', () => {
    it('streams start, deltas and done over SSE and persists both messages', async () => {
      const id = await createConversation();
      const res = await send(client, id, 'Hi EVA, plan my week please');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(res.headers['cache-control']).toContain('no-store');
      const list = events(res);
      expect(names(list)).toEqual(['start', 'delta', 'delta', 'delta', 'done']);
      expect(
        list
          .filter((e) => e.event === 'delta')
          .map((e) => (e.data as { text: string }).text)
          .join(''),
      ).toBe('Hello, world');
      expect((list.at(-1)!.data as { message: ChatMessage }).message).toMatchObject({
        role: 'assistant',
        status: 'complete',
        content: 'Hello, world',
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        servedModel: 'claude-opus-5-5',
        stopReason: 'end_turn',
      });

      const d = await detail(id);
      expect(d.conversation.title).toBe('Hi EVA, plan my week please');
      expect(d.messages.map((m) => [m.role, m.status, m.content])).toEqual([
        ['user', 'complete', 'Hi EVA, plan my week please'],
        ['assistant', 'complete', 'Hello, world'],
      ]);
    });

    it('answers "let’s welcome our team" with EVA’s own welcome, without the model', async () => {
      const id = await createConversation();
      const list = events(await send(client, id, 'Let’s welcome our team'));
      expect(providers.anthropic.calls).toHaveLength(0);
      expect((list.at(-1)!.data as { message: ChatMessage }).message.content).toContain(
        'I’m Eva, your personal assistant',
      );
    });

    it('sends the system prompt and prior turns as context', async () => {
      const id = await createConversation();
      await send(client, id, 'first');
      await send(client, id, 'second');

      const last = providers.anthropic.calls.at(-1)!;
      expect(last.system).toContain('EVA');
      expect(last.messages).toEqual([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: 'Hello, world' },
        { role: 'user', content: 'second' },
      ]);
    });

    it('refuses with 503 and stores nothing when the provider is unavailable', async () => {
      const id = await createConversation();
      providers.anthropic.statusValue = {
        state: 'disabled',
        reason: 'Anthropic is not enabled on this server.',
      };

      const res = await send(client, id, 'hello');

      expect(res.status).toBe(503);
      expect(apiErrorSchema.parse(res.body).message).toBe(
        'Anthropic is not enabled on this server.',
      );
      expect((await detail(id)).messages).toHaveLength(0);
      expect(providers.anthropic.calls).toHaveLength(0);
    });

    it('reports a provider error mid-stream, keeping the partial reply for context-free retry', async () => {
      const id = await createConversation();
      providers.anthropic.script = {
        kind: 'fail',
        code: 'overloaded',
        afterChunks: ['Partial ', 'answer'],
      };

      const list = events(await send(client, id, 'hello'));

      expect(names(list)).toEqual(['start', 'delta', 'delta', 'error']);
      expect(list.at(-1)!.data).toMatchObject({
        code: 'overloaded',
        retryable: true,
        message: 'The AI provider is temporarily overloaded. Try again shortly.',
        assistantMessage: { status: 'error', content: 'Partial answer', errorCode: 'overloaded' },
      });
      expect((await detail(id)).messages.at(-1)).toMatchObject({
        status: 'error',
        content: 'Partial answer',
      });
    });

    it('retries a failed reply in place, without sending the failed partial text as context', async () => {
      const id = await createConversation();
      providers.anthropic.script = {
        kind: 'fail',
        code: 'provider_unreachable',
        afterChunks: ['broken'],
      };
      const failed = events(await send(client, id, 'question'));
      const failedId = (failed[0].data as { assistantMessage: ChatMessage }).assistantMessage.id;

      providers.anthropic.script = { kind: 'reply', chunks: ['Recovered'] };
      const res = await client.post(`/api/conversations/${id}/messages/${failedId}/retry`);

      const list = events(res);
      expect(names(list)).toEqual(['start', 'delta', 'done']);
      expect((list[0].data as { userMessage: unknown }).userMessage).toBeNull();
      expect((list.at(-1)!.data as { message: ChatMessage }).message).toMatchObject({
        id: failedId,
        status: 'complete',
        content: 'Recovered',
        errorCode: null,
      });
      expect(providers.anthropic.calls.at(-1)!.messages).toEqual([
        { role: 'user', content: 'question' },
      ]);
      expect((await detail(id)).messages).toHaveLength(2);
    });

    it('only retries the latest, unsuccessful reply', async () => {
      const id = await createConversation();
      const firstId = (
        events(await send(client, id, 'one'))[0].data as { assistantMessage: ChatMessage }
      ).assistantMessage.id;

      expect((await client.post(`/api/conversations/${id}/messages/${firstId}/retry`)).status).toBe(
        409,
      );

      providers.anthropic.script = { kind: 'fail', code: 'provider_error' };
      await send(client, id, 'two');
      await t.prisma.message.update({ where: { id: firstId }, data: { status: 'error' } });
      expect((await client.post(`/api/conversations/${id}/messages/${firstId}/retry`)).status).toBe(
        409,
      );
    });

    it('treats a resent clientMessageId as a duplicate (safe network retry)', async () => {
      const id = await createConversation();
      const clientMessageId = crypto.randomUUID();
      await send(client, id, 'once', clientMessageId);

      const again = await send(client, id, 'once', clientMessageId);

      expect(again.status).toBe(409);
      expect((await detail(id)).messages).toHaveLength(2);
      expect(providers.anthropic.calls).toHaveLength(1);
    });

    it('validates message content', async () => {
      const id = await createConversation();
      expect((await send(client, id, '   ')).status).toBe(400);
      expect((await send(client, id, 'x'.repeat(MESSAGE_MAX_LENGTH + 1))).status).toBe(400);
      expect(
        (await client.post(`/api/conversations/${id}/messages`, { content: 'hi' })).status,
      ).toBe(400);
    });

    it('stores model output verbatim as inert text', async () => {
      const id = await createConversation();
      const payload = '<script>alert(1)</script> run `rm -rf /` now';
      providers.anthropic.script = { kind: 'reply', chunks: [payload] };

      await send(client, id, 'hi');

      expect((await detail(id)).messages.at(-1)!.content).toBe(payload);
    });

    it('never logs prompt content, even on failure', async () => {
      const logged: string[] = [];
      for (const level of ['log', 'warn', 'error', 'debug'] as const) {
        vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
      }
      const id = await createConversation();
      providers.anthropic.script = { kind: 'fail', code: 'provider_error' };

      await send(client, id, 'my secret diary entry 4711');

      vi.restoreAllMocks();
      expect(logged.some((line) => line.includes('Generation failed'))).toBe(true);
      expect(logged.join('\n')).not.toContain('4711');
    });
  });

  describe('cancellation and reconnect', () => {
    it('cancels generation when the client disconnects, keeping the partial reply', async () => {
      const id = await createConversation();
      providers.anthropic.script = { kind: 'slow' };

      const stream = await openStream(t.baseUrl, client, `/api/conversations/${id}/messages`, {
        content: 'long answer please',
        clientMessageId: crypto.randomUUID(),
      });
      expect(stream.status).toBe(200);
      await stream.readUntil((list) => list.filter((e) => e.event === 'delta').length >= 3);
      stream.disconnect();

      const assistant = await eventually(async () => {
        const m = (await detail(id)).messages.at(-1)!;
        return m.status === 'cancelled' ? m : null;
      });
      expect(assistant.content).toMatch(/^chunk0 chunk1 chunk2 /);
      expect(assistant.completedAt).not.toBeNull();
    });

    it('lets a reconnecting client see consistent state and continue the conversation', async () => {
      const id = await createConversation();
      providers.anthropic.script = { kind: 'slow' };
      const stream = await openStream(t.baseUrl, client, `/api/conversations/${id}/messages`, {
        content: 'first',
        clientMessageId: crypto.randomUUID(),
      });
      await stream.readUntil((list) => list.some((e) => e.event === 'delta'));
      stream.disconnect();
      await eventually(async () => (await detail(id)).messages.at(-1)!.status === 'cancelled');

      // After reconnecting: no message is stuck in `streaming`, and new turns work.
      providers.anthropic.script = { kind: 'reply', chunks: ['ok'] };
      const next = events(await send(client, id, 'second'));
      expect(names(next).at(-1)).toBe('done');
      expect((await detail(id)).messages.map((m) => m.status)).toEqual([
        'complete',
        'cancelled',
        'complete',
        'complete',
      ]);
    });

    it('stops a reply via the cancel endpoint', async () => {
      const id = await createConversation();
      providers.anthropic.script = { kind: 'slow' };
      const stream = await openStream(t.baseUrl, client, `/api/conversations/${id}/messages`, {
        content: 'go',
        clientMessageId: crypto.randomUUID(),
      });
      const started = await stream.readUntil((list) => list.some((e) => e.event === 'delta'));
      const assistantId = (started[0].data as { assistantMessage: ChatMessage }).assistantMessage
        .id;

      expect(
        (await client.post(`/api/conversations/${id}/messages/${assistantId}/cancel`)).status,
      ).toBe(204);

      const all = await stream.readUntil((list) => list.some((e) => e.event === 'cancelled'));
      expect(all.at(-1)).toMatchObject({
        event: 'cancelled',
        data: { assistantMessage: { status: 'cancelled' } },
      });
      expect(
        (await client.post(`/api/conversations/${id}/messages/${assistantId}/cancel`)).status,
      ).toBe(409);
    });

    it('rejects a second message while a reply is still streaming', async () => {
      const id = await createConversation();
      providers.anthropic.script = { kind: 'slow' };
      const stream = await openStream(t.baseUrl, client, `/api/conversations/${id}/messages`, {
        content: 'first',
        clientMessageId: crypto.randomUUID(),
      });
      await stream.readUntil((list) => list.some((e) => e.event === 'delta'));

      const second = await send(client, id, 'second');

      expect(second.status).toBe(409);
      stream.disconnect();
      await eventually(async () => (await detail(id)).messages.at(-1)!.status === 'cancelled');
    });

    it('marks replies left streaming by a crashed process as interrupted on startup, and allows retry', async () => {
      const id = await createConversation();
      const owner = await t.prisma.conversation.findUniqueOrThrow({ where: { id } });
      await t.prisma.message.create({
        data: {
          conversationId: id,
          userId: owner.userId,
          role: 'user',
          content: 'q',
          status: 'complete',
        },
      });
      const orphan = await t.prisma.message.create({
        data: {
          conversationId: id,
          userId: owner.userId,
          role: 'assistant',
          content: 'half',
          status: 'streaming',
          provider: 'anthropic',
          model: 'claude-opus-5-5',
        },
      });

      const restarted = await createTestApp({ providers });
      await restarted.close();

      expect((await t.prisma.message.findUniqueOrThrow({ where: { id: orphan.id } })).status).toBe(
        'interrupted',
      );
      const retried = events(
        await client.post(`/api/conversations/${id}/messages/${orphan.id}/retry`),
      );
      expect(names(retried).at(-1)).toBe('done');
    });
  });
});
