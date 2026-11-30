import type { BrowserClient, TestApp } from './support/test-app.js';

// Configuration is read when the app modules are first imported (see rate-limit.int-spec.ts).
process.env['CHAT_RATE_LIMIT_PER_MINUTE'] = '2';

describe('Chat rate limiting (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let client: BrowserClient;

  beforeAll(async () => {
    const support = await import('./support/test-app.js');
    const { scriptedProviders } = await import('./support/scripted-provider.js');
    t = await support.createTestApp({ providers: scriptedProviders() });
    await t.reset();
    ({ client } = await support.registerUser(t.app));
  });

  afterAll(async () => {
    await t.close();
  });

  it('limits generations per user and reports Retry-After', async () => {
    const created = await client.post('/api/conversations', {
      privacyMode: 'cloud_allowed',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    const id = (created.body as { conversation: { id: string } }).conversation.id;
    const send = () =>
      client.post(`/api/conversations/${id}/messages`, {
        content: 'hi',
        clientMessageId: crypto.randomUUID(),
      });

    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    const limited = await send();

    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(await t.prisma.message.count()).toBe(4);
  });
});
