import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { type FakeServer, startFakeAnthropic } from '../../test/fakes/fake-llm-servers.js';
import { AnthropicProvider } from './anthropic.provider.js';
import { type ChatStreamEvent, ProviderError } from './llm-provider.js';

function provider(overrides: Record<string, unknown>) {
  const values: Record<string, unknown> = {
    ANTHROPIC_ENABLED: true,
    ANTHROPIC_API_KEY: 'sk-ant-test-0000000000',
    ANTHROPIC_MODELS: ['claude-opus-5-5', 'claude-haiku-5-5'],
    ANTHROPIC_MAX_TOKENS: 64_000,
    ANTHROPIC_REFUSAL_FALLBACK: true,
    ...overrides,
  };
  return new AnthropicProvider({
    get: (k: string) => values[k],
  } as unknown as ConfigService as never);
}

async function collect(stream: AsyncIterable<ChatStreamEvent>) {
  const events: ChatStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const request = (
  content: string,
  model = 'claude-opus-5-5',
  signal = new AbortController().signal,
) => ({
  model,
  system: 'system prompt',
  messages: [{ role: 'user' as const, content }],
  signal,
});

describe('AnthropicProvider', () => {
  let fake: FakeServer;

  beforeAll(async () => {
    fake = await startFakeAnthropic();
  });

  afterAll(async () => {
    await fake.close();
  });

  beforeEach(() => {
    fake.requests.length = 0;
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('is a cloud provider', () => {
    expect(provider({ ANTHROPIC_BASE_URL: fake.url }).locality).toBe('cloud');
  });

  it('reports disabled without a configured key and never makes a request', async () => {
    const p = provider({
      ANTHROPIC_ENABLED: false,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_BASE_URL: fake.url,
    });

    expect(await p.status()).toMatchObject({ state: 'disabled' });
    await expect(collect(p.streamChat(request('hi')))).rejects.toMatchObject({
      code: 'provider_disabled',
    });
    expect(fake.requests).toHaveLength(0);
  });

  it('streams text deltas and reports completion details', async () => {
    const events = await collect(
      provider({ ANTHROPIC_BASE_URL: fake.url }).streamChat(request('hello there')),
    );

    const text = events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('');
    expect(text).toBe('Echo: hello there');
    expect(events.at(-1)).toEqual({
      type: 'done',
      stopReason: 'end_turn',
      servedModel: 'claude-opus-5-5',
      inputTokens: 11,
      outputTokens: expect.any(Number),
    });
  });

  it('sends the system prompt, history, effort and refusal fallback — and no sampling/thinking params', async () => {
    await collect(provider({ ANTHROPIC_BASE_URL: fake.url }).streamChat(request('x')));

    const sent = fake.requests[0];
    expect(sent.beta).toContain('server-side-fallback-2026-07-01');
    expect(sent.body).toMatchObject({
      model: 'claude-opus-5-5',
      // Cached: the fixed instructions (with the tools before them) and the conversation.
      system: [{ type: 'text', text: 'system prompt', cache_control: { type: 'ephemeral' } }],
      cache_control: { type: 'ephemeral' },
      messages: [{ role: 'user', content: 'x' }],
      output_config: { effort: 'medium' },
      fallbacks: 'default',
      stream: true,
    });
    expect(sent.body).not.toHaveProperty('temperature');
    expect(sent.body).not.toHaveProperty('thinking');
  });

  it('omits the fallback for models without it, or when disabled by config', async () => {
    await collect(
      provider({ ANTHROPIC_BASE_URL: fake.url }).streamChat(request('x', 'claude-haiku-5-5')),
    );
    await collect(
      provider({ ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_REFUSAL_FALLBACK: false }).streamChat(
        request('x'),
      ),
    );

    for (const sent of fake.requests) {
      expect(sent.body).not.toHaveProperty('fallbacks');
      expect(sent.beta ?? '').not.toContain('server-side-fallback');
    }
  });

  it('maps an overloaded upstream to a retryable, content-free error', async () => {
    const error = await collect(
      provider({ ANTHROPIC_BASE_URL: fake.url }).streamChat(request('[fail-upstream] secret')),
    )
      .then(() => null)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'overloaded', retryable: true });
    expect((error as Error).message).not.toContain('secret');
  });

  it('maps a broken stream to a provider error after partial output', async () => {
    const events: ChatStreamEvent[] = [];
    const error = await (async () => {
      for await (const e of provider({ ANTHROPIC_BASE_URL: fake.url }).streamChat(
        request('[fail-midstream] a b c d e'),
      )) {
        events.push(e);
      }
    })().catch((e: unknown) => e);

    expect(events.length).toBeGreaterThan(0);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).not.toBe('aborted');
  });

  it('stops promptly when aborted and reports `aborted`', async () => {
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    const error = await (async () => {
      for await (const e of provider({ ANTHROPIC_BASE_URL: fake.url }).streamChat(
        request('[slow]', 'claude-opus-5-5', controller.signal),
      )) {
        events.push(e);
        if (events.length === 2) controller.abort();
      }
    })().catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'aborted' });
    expect(events.length).toBeLessThan(10);
  });

  it('only accepts configured models', () => {
    const p = provider({ ANTHROPIC_BASE_URL: fake.url });
    expect(p.acceptsModel('claude-opus-5-5')).toBe(true);
    expect(p.acceptsModel('claude-sonnet-5-5')).toBe(false);
  });
});
