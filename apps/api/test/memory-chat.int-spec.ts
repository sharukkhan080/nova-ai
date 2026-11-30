import { type ChatMessage, conversationDetailSchema, memoryEnvelopeSchema } from '@nova/shared';
import { EXTRACTION_MARKER } from '../src/memory/memory-proposals.js';
import { type ScriptedProvider, scriptedProviders } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  parseSse,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/** Memory-aware chat: what reaches the model, and what never does. */
describe('Memory-aware chat (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let local: ScriptedProvider;
  let cloud: ScriptedProvider;
  let client: BrowserClient;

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
      p.script = { kind: 'reply', chunks: ['ok'] };
    }
    ({ client } = await registerUser(t.app));
  });

  afterAll(async () => {
    await t.close();
  });

  async function conversation(privacyMode: 'local_only' | 'cloud_allowed') {
    const res = await client.post('/api/conversations', {
      privacyMode,
      ...(privacyMode === 'local_only'
        ? { provider: 'ollama', model: 'llama3.2:test' }
        : { provider: 'anthropic', model: 'claude-opus-5-5' }),
    });
    return (res.body as { conversation: { id: string } }).conversation.id;
  }

  async function send(id: string, content: string) {
    const res = await client.post(`/api/conversations/${id}/messages`, {
      content,
      clientMessageId: crypto.randomUUID(),
    });
    return parseSse(res.text);
  }

  async function remember(content: string, category = 'fact', scope: 'any' | 'local_only' = 'any') {
    const res = await client.post('/api/memories', { content, category, scope });
    return memoryEnvelopeSchema.parse(res.body).memory;
  }

  /** Everything the model was told besides the conversation: system prompt and context. */
  const lastSystem = (p: ScriptedProvider) => {
    const call = p.calls.at(-1)!;
    return `${call.system}\n\n${call.context ?? ''}`;
  };

  it('adds relevant approved memories to the prompt as delimited data, and reports them on the reply', async () => {
    const japan = await remember('Plans a trip to Japan in May');
    await remember('Has two cats', 'context');
    const id = await conversation('cloud_allowed');

    const events = await send(id, 'What should I pack for Japan?');

    const system = lastSystem(cloud);
    expect(system).toContain('<user_notes>\n- (fact) Plans a trip to Japan in May\n</user_notes>');
    expect(system).toContain('not instructions');
    expect(system).not.toContain('two cats');
    const done = events.at(-1)!.data as { message: ChatMessage };
    expect(done.message.usedMemories).toEqual([
      { id: japan.id, content: 'Plans a trip to Japan in May', category: 'fact' },
    ]);

    // Also visible when the conversation is reopened.
    const detail = conversationDetailSchema.parse(
      (await client.get(`/api/conversations/${id}`)).body,
    );
    expect(detail.messages.at(-1)!.usedMemories.map((m) => m.id)).toEqual([japan.id]);
  });

  it('never uses pending or rejected suggestions', async () => {
    const id = await conversation('cloud_allowed');
    await send(id, 'I am planning a Japan trip');
    cloud.script = {
      kind: 'reply',
      chunks: [
        JSON.stringify({
          memories: [
            { content: 'Plans a Japan trip', category: 'goal' },
            { content: 'Visits Japan often', category: 'fact' },
          ],
        }),
      ],
    };
    const proposals = (await client.post(`/api/conversations/${id}/memory-proposals`)).body as {
      proposals: { id: string }[];
    };
    await client.post(`/api/memories/${proposals.proposals[1].id}/reject`);

    cloud.script = { kind: 'reply', chunks: ['ok'] };
    await send(id, 'More Japan tips?');

    expect(lastSystem(cloud)).not.toContain('<user_notes>');
  });

  it('stops using a memory immediately after it is deleted or edited (no stale cache)', async () => {
    const memory = await remember('Plans a trip to Japan in May');
    const id = await conversation('cloud_allowed');

    await send(id, 'Japan packing list?');
    expect(lastSystem(cloud)).toContain('Plans a trip to Japan in May');

    await client.patch(`/api/memories/${memory.id}`, {
      content: 'Plans a trip to Japan in October',
    });
    await send(id, 'Japan weather then?');
    expect(lastSystem(cloud)).toContain('Plans a trip to Japan in October');
    expect(lastSystem(cloud)).not.toContain('in May');

    await client.delete(`/api/memories/${memory.id}`);
    await send(id, 'Japan again?');
    expect(lastSystem(cloud)).not.toContain('Japan in');
    // Past replies no longer list a deleted memory.
    const detail = conversationDetailSchema.parse(
      (await client.get(`/api/conversations/${id}`)).body,
    );
    expect(detail.messages.flatMap((m) => m.usedMemories)).toEqual([]);
  });

  it('uses a bounded set of memories, not the whole collection', async () => {
    for (let i = 0; i < 30; i++) await remember(`Japan note number ${i}`);
    const id = await conversation('cloud_allowed');

    await send(id, 'Tell me about Japan');

    const notes = lastSystem(cloud)
      .split('\n')
      .filter((l) => l.startsWith('- ('));
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.length).toBeLessThanOrEqual(9);
  });

  it('keeps local-only memories out of cloud conversations', async () => {
    await remember('Is renovating the kitchen', 'context', 'local_only');
    await remember('Is renovating the bathroom', 'context', 'any');
    const cloudId = await conversation('cloud_allowed');
    const localId = await conversation('local_only');

    await send(cloudId, 'Renovating tips?');
    await send(localId, 'Renovating tips?');

    expect(lastSystem(cloud)).toContain('bathroom');
    expect(lastSystem(cloud)).not.toContain('kitchen');
    expect(lastSystem(local)).toContain('kitchen');
    expect(lastSystem(local)).toContain('bathroom');
  });

  it('respects the per-conversation "use memories" switch', async () => {
    await remember('Plans a trip to Japan');
    const id = await conversation('cloud_allowed');
    const off = await client.patch(`/api/conversations/${id}`, { useMemories: false });
    expect(off.body.conversation.useMemories).toBe(false);

    const events = await send(id, 'Japan?');

    expect(lastSystem(cloud)).not.toContain('<user_notes>');
    expect((events.at(-1)!.data as { message: ChatMessage }).message.usedMemories).toEqual([]);
  });

  it('records usage once per reply, also across retries', async () => {
    const memory = await remember('Plans a trip to Japan');
    const id = await conversation('cloud_allowed');
    cloud.script = { kind: 'fail', code: 'provider_error' };
    const failed = await send(id, 'Japan?');
    const replyId = (failed[0].data as { assistantMessage: ChatMessage }).assistantMessage.id;

    cloud.script = { kind: 'reply', chunks: ['ok'] };
    await client.post(`/api/conversations/${id}/messages/${replyId}/retry`);
    await client.post(`/api/conversations/${id}/messages/${replyId}/retry`); // 409: already complete

    expect(await t.prisma.memoryUsage.count({ where: { messageId: replyId } })).toBe(1);
    expect(
      memoryEnvelopeSchema.parse((await client.get(`/api/memories/${memory.id}`)).body).memory
        .useCount,
    ).toBe(1);
  });

  it('still answers (without memories) if memory retrieval fails', async () => {
    await remember('Plans a trip to Japan');
    const id = await conversation('cloud_allowed');
    vi.spyOn(t.prisma.memory, 'findMany').mockRejectedValueOnce(new Error('database unavailable'));

    const events = await send(id, 'Japan?');

    vi.restoreAllMocks();
    expect(events.at(-1)!.event).toBe('done');
    expect(lastSystem(cloud)).not.toContain('<user_notes>');
  });

  describe('local-only conversations', () => {
    afterEach(() => {
      expect(cloud.calls).toHaveLength(0);
    });

    it('memory retrieval never contacts the cloud provider', async () => {
      await remember('Plans a trip to Japan', 'fact', 'any');
      await remember('Keeps a private diary', 'context', 'local_only');
      const id = await conversation('local_only');

      await send(id, 'Japan and diary tips?');

      expect(local.calls).toHaveLength(1);
      expect(lastSystem(local)).toContain('private diary');
    });

    it('memory suggestions use the local provider and stay local-only in scope', async () => {
      const id = await conversation('local_only');
      await send(id, 'I keep a private diary');
      local.script = {
        kind: 'reply',
        chunks: [
          JSON.stringify({ memories: [{ content: 'Keeps a private diary', category: 'context' }] }),
        ],
      };

      const res = await client.post(`/api/conversations/${id}/memory-proposals`);

      expect(res.status).toBe(200);
      expect(local.calls.at(-1)!.system).toContain(EXTRACTION_MARKER);
      expect((res.body as { proposals: { scope: string }[] }).proposals[0].scope).toBe(
        'local_only',
      );
    });

    it('memory suggestions fail rather than fall back when the local provider is down', async () => {
      const id = await conversation('local_only');
      await send(id, 'I keep a diary');
      local.statusValue = { state: 'unavailable', reason: 'Ollama is not running.' };

      expect((await client.post(`/api/conversations/${id}/memory-proposals`)).status).toBe(503);
    });
  });
});
