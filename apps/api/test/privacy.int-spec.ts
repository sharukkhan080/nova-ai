import type { ChatMessage } from '@nova/shared';
import { type ScriptedProvider, scriptedProviders } from './support/scripted-provider.js';
import { eventually, openStream } from './support/streaming.js';
import {
  type BrowserClient,
  createTestApp,
  parseSse,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/**
 * Local-only conversations must never reach the cloud provider. The cloud
 * provider here is a spy: any call to it — first attempt, retry, after errors,
 * after a model change — fails the test.
 */
describe('Local-only privacy boundary (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let local: ScriptedProvider;
  let cloud: ScriptedProvider;
  let client: BrowserClient;
  let conversationId: string;

  const SECRET = 'my private medical note';

  const send = (content: string) =>
    client.post(`/api/conversations/${conversationId}/messages`, {
      content,
      clientMessageId: crypto.randomUUID(),
    });

  beforeAll(async () => {
    const providers = scriptedProviders();
    local = providers.ollama;
    cloud = providers.anthropic;
    t = await createTestApp({ providers });
  });

  beforeEach(async () => {
    await t.reset();
    for (const p of [local, cloud]) {
      p.calls.length = 0;
      p.statusValue = { state: 'available' };
      p.script = { kind: 'reply', chunks: ['local ', 'reply'] };
    }
    ({ client } = await registerUser(t.app));
    const res = await client.post('/api/conversations', {
      privacyMode: 'local_only',
      provider: 'ollama',
      model: 'llama3.2:test',
    });
    conversationId = (res.body as { conversation: { id: string } }).conversation.id;
  });

  afterEach(() => {
    // The invariant every test in this file must uphold.
    expect(cloud.calls).toHaveLength(0);
    expect(cloud.contentSent.join(' ')).not.toContain(SECRET);
  });

  afterAll(async () => {
    await t.close();
  });

  it('generates with the local provider only', async () => {
    const res = await send(SECRET);
    expect(parseSse(res.text).at(-1)!.event).toBe('done');
    expect(local.calls).toHaveLength(1);
    expect(local.contentSent).toContain(SECRET);
  });

  it('does not fall back to the cloud when the local provider is unavailable', async () => {
    local.statusValue = {
      state: 'unavailable',
      reason: 'Ollama is not running at http://127.0.0.1:11434.',
    };

    const res = await send(SECRET);

    expect(res.status).toBe(503);
    expect(local.calls).toHaveLength(0);
  });

  it('does not fall back to the cloud when the local provider fails (before or mid-stream)', async () => {
    local.script = { kind: 'fail', code: 'provider_unreachable' };
    expect(parseSse((await send(SECRET)).text).at(-1)!.event).toBe('error');

    local.script = { kind: 'fail', code: 'overloaded', afterChunks: ['part'] };
    expect(parseSse((await send(`${SECRET} again`)).text).at(-1)!.event).toBe('error');
  });

  it('retries on the local provider only', async () => {
    local.script = { kind: 'fail', code: 'provider_error' };
    const first = parseSse((await send(SECRET)).text);
    const failedId = (first[0].data as { assistantMessage: ChatMessage }).assistantMessage.id;

    local.script = { kind: 'reply', chunks: ['ok'] };
    const retry = await client.post(
      `/api/conversations/${conversationId}/messages/${failedId}/retry`,
    );

    expect(parseSse(retry.text).at(-1)!.event).toBe('done');
    expect(local.calls).toHaveLength(2);
  });

  it('cancels and continues locally', async () => {
    local.script = { kind: 'slow' };
    const stream = await openStream(
      t.baseUrl,
      client,
      `/api/conversations/${conversationId}/messages`,
      {
        content: SECRET,
        clientMessageId: crypto.randomUUID(),
      },
    );
    await stream.readUntil((events) => events.some((e) => e.event === 'delta'));
    stream.disconnect();
    await eventually(async () => {
      const last = await t.prisma.message.findFirst({
        where: { conversationId },
        orderBy: { seq: 'desc' },
      });
      return last?.status === 'cancelled';
    });

    local.script = { kind: 'reply', chunks: ['fine'] };
    expect(parseSse((await send('next')).text).at(-1)!.event).toBe('done');
  });

  it('refuses switching the conversation to a cloud model', async () => {
    const res = await client.patch(`/api/conversations/${conversationId}`, {
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Local-only conversations can only use local models');
    expect(parseSse((await send(SECRET)).text).at(-1)!.event).toBe('done');
    expect(local.calls).toHaveLength(1);
  });

  it('refuses creating a local-only conversation with a cloud provider', async () => {
    const res = await client.post('/api/conversations', {
      privacyMode: 'local_only',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    expect(res.status).toBe(400);
  });

  it('is also enforced by the database if the API were bypassed', async () => {
    await expect(
      t.prisma.conversation.update({
        where: { id: conversationId },
        data: { provider: 'anthropic' },
      }),
    ).rejects.toThrow();

    const owner = await t.prisma.conversation.findUniqueOrThrow({ where: { id: conversationId } });
    await expect(
      t.prisma.message.create({
        data: {
          conversationId,
          userId: owner.userId,
          role: 'assistant',
          content: '',
          status: 'complete',
          provider: 'anthropic',
          model: 'claude-opus-5-5',
        },
      }),
    ).rejects.toThrow();
  });

  it('control: a cloud-allowed conversation does reach the cloud provider (the spy works)', async () => {
    const res = await client.post('/api/conversations', {
      privacyMode: 'cloud_allowed',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    const id = (res.body as { conversation: { id: string } }).conversation.id;

    await client.post(`/api/conversations/${id}/messages`, {
      content: 'public question',
      clientMessageId: crypto.randomUUID(),
    });

    expect(cloud.calls).toHaveLength(1);
    cloud.calls.length = 0; // keep the afterEach invariant about local-only content meaningful
  });
});
