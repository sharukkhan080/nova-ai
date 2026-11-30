import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { type FakeServer, startFakeOllama } from '../../test/fakes/fake-llm-servers.js';
import { type ChatStreamEvent, ProviderError } from './llm-provider.js';
import { OllamaProvider } from './ollama.provider.js';

function provider(baseUrl: string, enabled = true) {
  const values: Record<string, unknown> = {
    OLLAMA_ENABLED: enabled,
    OLLAMA_BASE_URL: baseUrl,
    OLLAMA_NUM_CTX: 8192,
    OLLAMA_KEEP_ALIVE: '30m',
  };
  return new OllamaProvider({ get: (k: string) => values[k] } as unknown as ConfigService as never);
}

const request = (content: string, signal = new AbortController().signal) => ({
  model: 'llama3.2:fake',
  system: 'system prompt',
  messages: [{ role: 'user' as const, content }],
  signal,
});

async function run(stream: AsyncIterable<ChatStreamEvent>) {
  const events: ChatStreamEvent[] = [];
  const error = await (async () => {
    for await (const e of stream) events.push(e);
  })().catch((e: unknown) => e);
  return {
    events,
    error,
    text: events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join(''),
  };
}

describe('OllamaProvider', () => {
  let fake: FakeServer;

  beforeAll(async () => {
    fake = await startFakeOllama();
  });

  afterAll(async () => {
    await fake.close();
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => vi.restoreAllMocks());

  it('is a local provider', () => {
    expect(provider(fake.url).locality).toBe('local');
  });

  it('reports available and lists installed models', async () => {
    const p = provider(fake.url);
    expect(await p.status()).toEqual({ state: 'available' });
    expect(await p.listModels()).toEqual([
      { id: 'llama3.2:fake', label: 'llama3.2:fake', tools: true },
      { id: 'qwen2.5:fake', label: 'qwen2.5:fake', tools: false },
    ]);
  });

  it('reports unavailable with an explanation when Ollama is not running', async () => {
    const p = provider('http://127.0.0.1:9');
    const status = await p.status();
    expect(status.state).toBe('unavailable');
    expect(status).toHaveProperty(
      'reason',
      expect.stringContaining('not running at http://127.0.0.1:9'),
    );
    expect(await p.listModels()).toEqual([]);
  });

  it('reports disabled when turned off', async () => {
    expect(await provider(fake.url, false).status()).toMatchObject({ state: 'disabled' });
  });

  it('streams NDJSON chunks and sends the system prompt first', async () => {
    fake.requests.length = 0;
    const { events, text, error } = await run(provider(fake.url).streamChat(request('hi there')));

    expect(error).toBeUndefined();
    expect(text).toBe('Echo: hi there');
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      stopReason: 'stop',
      servedModel: 'llama3.2:fake',
    });
    const chat = fake.requests.find((r) => r.path === '/api/chat');
    expect(chat?.body).toMatchObject({
      model: 'llama3.2:fake',
      stream: true,
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: 'hi there' },
      ],
    });
    expect(chat?.body).not.toHaveProperty('format');
  });

  it('sets the context window and keep-alive, and keeps the system prompt fixed', async () => {
    fake.requests.length = 0;
    await run(
      provider(fake.url).streamChat({
        ...request('second'),
        messages: [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'second' },
        ],
        context: 'Now: Tuesday',
      }),
    );
    const chat = fake.requests.find((r) => r.path === '/api/chat');
    expect(chat?.body).toMatchObject({ options: { num_ctx: 8192 }, keep_alive: '30m' });
    const messages = (chat?.body as { messages: { role: string; content: string }[] }).messages;
    // The per-reply context goes before the latest user turn only; the system prompt
    // (and with it the tools and earlier turns) stays identical from reply to reply.
    expect(messages[0].content).toMatch(/^system prompt\n\nThe latest user message may begin/);
    expect(messages[1].content).toBe('first');
    expect(messages[3].content).toBe('<context>\nNow: Tuesday\n</context>\n\nsecond');
  });

  it('asks Ollama for constrained JSON when the caller needs a JSON object', async () => {
    fake.requests.length = 0;
    await run(provider(fake.url).streamChat({ ...request('extract'), json: true }));
    const chat = fake.requests.find((r) => r.path === '/api/chat');
    expect(chat?.body).toMatchObject({ format: 'json' });
  });

  it('maps an upstream failure to a provider error', async () => {
    const { error } = await run(provider(fake.url).streamChat(request('[fail-upstream]')));
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'provider_error' });
  });

  it('treats a stream cut off before `done` as an interrupted provider', async () => {
    const { events, error } = await run(
      provider(fake.url).streamChat(request('[fail-midstream] a b c d')),
    );
    expect(events.length).toBeGreaterThan(0);
    expect(error).toMatchObject({ code: 'provider_unreachable' });
  });

  it('reports unreachable when Ollama is down at generation time', async () => {
    const { error } = await run(provider('http://127.0.0.1:9').streamChat(request('hi')));
    expect(error).toMatchObject({ code: 'provider_unreachable' });
  });

  it('stops when aborted', async () => {
    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    const error = await (async () => {
      for await (const e of provider(fake.url).streamChat(request('[slow]', controller.signal))) {
        events.push(e);
        if (events.length === 2) controller.abort();
      }
    })().catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'aborted' });
    expect(events.length).toBeLessThan(10);
  });
});
