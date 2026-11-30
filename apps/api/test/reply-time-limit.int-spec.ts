import { Logger } from '@nestjs/common';
import { conversationDetailSchema, streamErrorEventSchema } from '@nova/shared';
import type { TestApp } from './support/test-app.js';

// Configuration is read when the app modules are first imported (see rate-limit.int-spec.ts),
// so they are imported dynamically below. This app enforces a short reply limit (default 180 s).
process.env['CHAT_REPLY_TIME_LIMIT_SECONDS'] = '5';

describe('Reply time limit (integration, real PostgreSQL)', () => {
  let t: TestApp;
  let support: typeof import('./support/test-app.js');
  let providers: ReturnType<typeof import('./support/scripted-provider.js').scriptedProviders>;

  beforeAll(async () => {
    support = await import('./support/test-app.js');
    const { scriptedProviders } = await import('./support/scripted-provider.js');
    providers = scriptedProviders();
    t = await support.createTestApp({ providers });
  });

  afterAll(async () => {
    await t.close();
  });

  it('stops a reply that runs past the limit, including tool rounds, as a retryable error', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await t.reset();
    providers.ollama.toolModels = new Set(['llama3.2:test']);
    // Each round is slow and keeps calling a tool: only the time limit can end it in time.
    providers.ollama.script = {
      kind: 'tools',
      rounds: [{ text: ['a ', 'b ', 'c '], calls: [{ name: 'list_tasks', input: {} }] }],
      delayMs: 700,
    };
    const { client } = await support.registerUser(t.app);
    const created = await client.post('/api/conversations', {
      privacyMode: 'local_only',
      provider: 'ollama',
      model: 'llama3.2:test',
    });
    const id = (created.body as { conversation: { id: string } }).conversation.id;

    const started = Date.now();
    const res = await client.post(`/api/conversations/${id}/messages`, {
      content: 'loop forever',
      clientMessageId: crypto.randomUUID(),
    });
    const elapsed = Date.now() - started;
    const events = support.parseSse(res.text);

    expect(elapsed).toBeGreaterThanOrEqual(5000);
    expect(elapsed).toBeLessThan(8000);
    expect(events.at(-1)!.event).toBe('error');
    expect(streamErrorEventSchema.parse(events.at(-1)!.data)).toMatchObject({
      code: 'time_limit',
      retryable: true,
    });
    const detail = conversationDetailSchema.parse(
      (await client.get(`/api/conversations/${id}`)).body,
    );
    expect(detail.messages.at(-1)).toMatchObject({ status: 'error', errorCode: 'time_limit' });
  }, 20_000);
});
