import { type Memory, memoryExportSchema, memoryListSchema } from '@nova/shared';
import { type ScriptedProvider, scriptedProviders } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/** No memory operation can reach another user's data. */
describe('Memory isolation (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let cloud: ScriptedProvider;
  let alice: BrowserClient;
  let bob: BrowserClient;
  let aliceMemory: Memory;
  let alicePending: Memory;
  let aliceConversation: string;
  let bobConversation: string;

  beforeAll(async () => {
    const providers = scriptedProviders();
    cloud = providers.anthropic;
    t = await createTestApp({ providers });
  });

  beforeEach(async () => {
    await t.reset();
    cloud.script = { kind: 'reply', chunks: ['ok'] };
    ({ client: alice } = await registerUser(t.app, { email: 'alice@example.com' }));
    ({ client: bob } = await registerUser(t.app, { email: 'bob@example.com' }));

    const create = async (c: BrowserClient) =>
      (
        (
          await c.post('/api/conversations', {
            privacyMode: 'cloud_allowed',
            provider: 'anthropic',
            model: 'claude-opus-5-5',
          })
        ).body as {
          conversation: { id: string };
        }
      ).conversation.id;
    aliceConversation = await create(alice);
    bobConversation = await create(bob);

    aliceMemory = (
      await alice.post('/api/memories', {
        content: 'Alice plans a trip to Japan',
        category: 'fact',
        scope: 'any',
      })
    ).body.memory;
    await alice.post(`/api/conversations/${aliceConversation}/messages`, {
      content: 'I like tea',
      clientMessageId: crypto.randomUUID(),
    });
    cloud.script = {
      kind: 'reply',
      chunks: [
        JSON.stringify({ memories: [{ content: 'Alice likes tea', category: 'preference' }] }),
      ],
    };
    alicePending = (await alice.post(`/api/conversations/${aliceConversation}/memory-proposals`))
      .body.proposals[0];
    cloud.script = { kind: 'reply', chunks: ['ok'] };
    cloud.calls.length = 0;
  });

  afterAll(async () => {
    await t.close();
  });

  async function aliceUnchanged() {
    const rows = await t.prisma.memory.findMany({
      where: {
        userId: (await t.prisma.memory.findUniqueOrThrow({ where: { id: aliceMemory.id } })).userId,
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => [r.content, r.status])).toEqual([
      ['Alice plans a trip to Japan', 'approved'],
      ['Alice likes tea', 'pending'],
    ]);
  }

  it('lists, searches and exports only the caller’s memories', async () => {
    for (const status of ['approved', 'pending', 'rejected']) {
      expect(
        memoryListSchema.parse((await bob.get(`/api/memories?status=${status}`)).body).memories,
      ).toEqual([]);
    }
    expect(memoryListSchema.parse((await bob.get('/api/memories?q=Japan')).body).memories).toEqual(
      [],
    );
    expect(memoryExportSchema.parse((await bob.get('/api/memories/export')).body).memories).toEqual(
      [],
    );
  });

  it.each([
    ['read', (id: string) => bob.get(`/api/memories/${id}`)],
    ['edit', (id: string) => bob.patch(`/api/memories/${id}`, { content: 'Pwned memory' })],
    ['delete', (id: string) => bob.delete(`/api/memories/${id}`)],
    ['approve', (id: string) => bob.post(`/api/memories/${id}/approve`, {})],
    ['reject', (id: string) => bob.post(`/api/memories/${id}/reject`)],
  ])('cannot %s another user’s memory (404)', async (_label, act) => {
    for (const id of [aliceMemory.id, alicePending.id]) {
      const res = await act(id);
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Memory not found');
    }
    await aliceUnchanged();
  });

  it('cannot use another user’s memory as a replacement target', async () => {
    cloud.script = {
      kind: 'reply',
      chunks: [
        JSON.stringify({ memories: [{ content: 'Bob likes coffee', category: 'preference' }] }),
      ],
    };
    await bob.post(`/api/conversations/${bobConversation}/messages`, {
      content: 'coffee',
      clientMessageId: crypto.randomUUID(),
    });
    const bobPending = (await bob.post(`/api/conversations/${bobConversation}/memory-proposals`))
      .body.proposals[0];

    const res = await bob.post(`/api/memories/${bobPending.id}/approve`, {
      replaceMemoryId: aliceMemory.id,
    });

    expect(res.status).toBe(400);
    await aliceUnchanged();
  });

  it('cannot request suggestions from another user’s conversation', async () => {
    expect(
      (await bob.post(`/api/conversations/${aliceConversation}/memory-proposals`)).status,
    ).toBe(404);
    expect(cloud.calls).toHaveLength(0);
  });

  it('never puts another user’s memories into a prompt', async () => {
    await bob.post(`/api/conversations/${bobConversation}/messages`, {
      content: 'Japan trip tips?',
      clientMessageId: crypto.randomUUID(),
    });
    expect(cloud.calls.at(-1)!.system).not.toContain('Alice');
    expect(cloud.calls.at(-1)!.context ?? '').not.toContain('Alice');
  });

  it('requires a session for every memory route', async () => {
    const { client: anon } = await registerUser(t.app);
    await anon.post('/api/auth/logout');
    for (const res of [
      await anon.get('/api/memories'),
      await anon.get('/api/memories/export'),
      await anon.get(`/api/memories/${aliceMemory.id}`),
      await anon.post('/api/memories', { content: 'x y z', category: 'fact', scope: 'any' }),
    ]) {
      expect(res.status).toBe(401);
    }
  });

  describe('database constraints (if the API were bypassed)', () => {
    const userIdOf = async (email: string) =>
      (await t.prisma.user.findUniqueOrThrow({ where: { email } })).id;

    it('rejects a usage record linking one user’s message to another user’s memory', async () => {
      const bobId = await userIdOf('bob@example.com');
      await bob.post(`/api/conversations/${bobConversation}/messages`, {
        content: 'hi',
        clientMessageId: crypto.randomUUID(),
      });
      const bobReply = await t.prisma.message.findFirstOrThrow({
        where: { userId: bobId, role: 'assistant' },
      });

      await expect(
        t.prisma.memoryUsage.create({
          data: { messageId: bobReply.id, memoryId: aliceMemory.id, userId: bobId },
        }),
      ).rejects.toThrow();
    });

    it('rejects provenance or conflict references to another user’s rows', async () => {
      const bobId = await userIdOf('bob@example.com');
      const base = {
        userId: bobId,
        category: 'fact' as const,
        status: 'pending' as const,
        source: 'suggestion' as const,
        scope: 'any' as const,
      };
      await expect(
        t.prisma.memory.create({
          data: {
            ...base,
            content: 'Stolen provenance',
            normalizedContent: 'stolen provenance',
            sourceConversationId: aliceConversation,
          },
        }),
      ).rejects.toThrow();
      await expect(
        t.prisma.memory.create({
          data: {
            ...base,
            content: 'Stolen conflict',
            normalizedContent: 'stolen conflict',
            conflictsWithId: aliceMemory.id,
          },
        }),
      ).rejects.toThrow();
    });

    it('rejects duplicate live memories and multi-line content', async () => {
      const aliceId = await userIdOf('alice@example.com');
      const base = {
        userId: aliceId,
        category: 'fact' as const,
        status: 'approved' as const,
        source: 'manual' as const,
        scope: 'any' as const,
      };
      await expect(
        t.prisma.memory.create({
          data: {
            ...base,
            content: 'Alice plans a trip to Japan!',
            normalizedContent: 'alice plans a trip to japan',
          },
        }),
      ).rejects.toThrow();
      await expect(
        t.prisma.memory.create({
          data: { ...base, content: 'two\nlines', normalizedContent: 'two lines' },
        }),
      ).rejects.toThrow();
    });
  });
});
