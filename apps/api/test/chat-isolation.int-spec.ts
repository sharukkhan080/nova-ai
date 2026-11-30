import { type ChatMessage, conversationListSchema } from '@nova/shared';
import { scriptedProviders } from './support/scripted-provider.js';
import {
  type BrowserClient,
  createTestApp,
  parseSse,
  registerUser,
  type TestApp,
} from './support/test-app.js';

/** Users can never read, list, modify or delete another user's conversations or messages. */
describe('Chat ownership isolation (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let providers: ReturnType<typeof scriptedProviders>;
  let alice: BrowserClient;
  let bob: BrowserClient;
  let aliceConversation: string;
  let aliceReply: ChatMessage;
  let bobConversation: string;

  beforeAll(async () => {
    providers = scriptedProviders();
    t = await createTestApp({ providers });
  });

  beforeEach(async () => {
    await t.reset();
    providers.anthropic.calls.length = 0;
    providers.anthropic.script = { kind: 'fail', code: 'provider_error', afterChunks: ['partial'] };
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
        ).body as { conversation: { id: string } }
      ).conversation.id;
    aliceConversation = await create(alice);
    bobConversation = await create(bob);

    const res = await alice.post(`/api/conversations/${aliceConversation}/messages`, {
      content: 'alice private',
      clientMessageId: crypto.randomUUID(),
    });
    aliceReply = (parseSse(res.text)[0].data as { assistantMessage: ChatMessage }).assistantMessage;
    providers.anthropic.calls.length = 0;
  });

  afterAll(async () => {
    await t.close();
  });

  async function aliceUnchanged() {
    const conversation = await t.prisma.conversation.findUniqueOrThrow({
      where: { id: aliceConversation },
    });
    expect(conversation.title).toBe('alice private');
    const messages = await t.prisma.message.findMany({
      where: { conversationId: aliceConversation },
      orderBy: { seq: 'asc' },
    });
    expect(messages.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ]);
    expect(providers.anthropic.calls).toHaveLength(0);
  }

  it('lists only the caller’s conversations', async () => {
    const list = conversationListSchema.parse(
      (await bob.get('/api/conversations')).body,
    ).conversations;
    expect(list.map((c) => c.id)).toEqual([bobConversation]);
  });

  it.each([
    ['read', (id: string) => bob.get(`/api/conversations/${id}`)],
    ['rename', (id: string) => bob.patch(`/api/conversations/${id}`, { title: 'pwned' })],
    ['delete', (id: string) => bob.delete(`/api/conversations/${id}`)],
    [
      'post a message into',
      (id: string) =>
        bob.post(`/api/conversations/${id}/messages`, {
          content: 'hi',
          clientMessageId: crypto.randomUUID(),
        }),
    ],
  ])('cannot %s another user’s conversation (404)', async (_label, act) => {
    const res = await act(aliceConversation);
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('Conversation not found');
    await aliceUnchanged();
  });

  it('cannot retry or cancel another user’s message (404), even via their own conversation id', async () => {
    for (const conversation of [aliceConversation, bobConversation]) {
      expect(
        (await bob.post(`/api/conversations/${conversation}/messages/${aliceReply.id}/retry`))
          .status,
      ).toBe(404);
      expect(
        (await bob.post(`/api/conversations/${conversation}/messages/${aliceReply.id}/cancel`))
          .status,
      ).toBe(404);
    }
    await aliceUnchanged();
  });

  it('never returns another user’s messages', async () => {
    const own = await bob.get(`/api/conversations/${bobConversation}`);
    expect(own.status).toBe(200);
    expect(JSON.stringify(own.body)).not.toContain('alice private');
  });

  it('requires a session for every chat route', async () => {
    const anonymous = await registerUser(t.app).then(async ({ client }) => {
      await client.post('/api/auth/logout');
      return client;
    });
    for (const res of [
      await anonymous.get('/api/conversations'),
      await anonymous.get(`/api/conversations/${aliceConversation}`),
      await anonymous.get('/api/ai/providers'),
    ]) {
      expect(res.status).toBe(401);
    }
  });
});
