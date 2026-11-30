import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import {
  type FakeServer,
  startFakeAnthropic,
  startFakeOllama,
} from '../../test/fakes/fake-llm-servers.js';
import { AnthropicProvider } from './anthropic.provider.js';
import type { ChatRequest, ChatStreamEvent, ChatTurn, ToolSpec } from './llm-provider.js';
import { OllamaProvider } from './ollama.provider.js';

/*
 * Native tool calling through the real adapters (and the real Anthropic SDK)
 * against the fake Ollama / Anthropic servers.
 */

const tools: ToolSpec[] = [
  {
    name: 'list_tasks',
    description: 'List tasks',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const toolHistory: ChatTurn[] = [
  { role: 'user', content: '[call list_tasks {}]' },
  {
    role: 'assistant',
    content: 'Let me check.',
    toolCalls: [{ id: 'call_a', name: 'list_tasks', input: {} }],
  },
  {
    role: 'tool_results',
    results: [{ callId: 'call_a', name: 'list_tasks', content: '{"total":0}', isError: false }],
  },
];

function ollama(baseUrl: string, enabled = true) {
  const values: Record<string, unknown> = { OLLAMA_ENABLED: enabled, OLLAMA_BASE_URL: baseUrl };
  return new OllamaProvider({ get: (k: string) => values[k] } as unknown as ConfigService as never);
}

function anthropic(baseUrl: string) {
  const values: Record<string, unknown> = {
    ANTHROPIC_ENABLED: true,
    ANTHROPIC_API_KEY: 'sk-ant-test-0000000000',
    ANTHROPIC_MODELS: ['claude-opus-5-5'],
    ANTHROPIC_MAX_TOKENS: 64_000,
    ANTHROPIC_REFUSAL_FALLBACK: false,
    ANTHROPIC_BASE_URL: baseUrl,
  };
  return new AnthropicProvider({
    get: (k: string) => values[k],
  } as unknown as ConfigService as never);
}

const request = (model: string, extra: Partial<ChatRequest> = {}): ChatRequest => ({
  model,
  system: 'system prompt',
  messages: [{ role: 'user', content: '[call list_tasks {"view":"today"}]' }],
  signal: new AbortController().signal,
  ...extra,
});

async function collect(stream: AsyncIterable<ChatStreamEvent>) {
  const events: ChatStreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return {
    events,
    calls: events.flatMap((e) => (e.type === 'tool_call' ? [e.call] : [])),
    text: events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join(''),
  };
}

describe('Ollama tool calling', () => {
  let fake: FakeServer;
  const chatBody = () => fake.requests.find((r) => r.path === '/api/chat')?.body;

  beforeAll(async () => {
    fake = await startFakeOllama();
  });
  afterAll(async () => {
    await fake.close();
  });
  beforeEach(() => {
    fake.requests.length = 0;
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('detects tool support from /api/show, sending only the model name', async () => {
    const p = ollama(fake.url);
    expect(await p.supportsTools('llama3.2:fake')).toBe(true);
    expect(await p.supportsTools('qwen2.5:fake')).toBe(false);
    expect(await p.supportsTools('missing:model')).toBe(false);
    expect(await ollama('http://127.0.0.1:9').supportsTools('llama3.2:fake')).toBe(false);
    expect(await ollama(fake.url, false).supportsTools('llama3.2:fake')).toBe(false);
    expect(fake.requests.filter((r) => r.path === '/api/show').map((r) => r.body)).toEqual([
      { model: 'llama3.2:fake' },
      { model: 'qwen2.5:fake' },
      { model: 'missing:model' },
    ]);
  });

  it('sends no tools unless offered, and then reports no calls', async () => {
    const { calls } = await collect(ollama(fake.url).streamChat(request('llama3.2:fake')));
    expect(calls).toEqual([]);
    expect(chatBody()).not.toHaveProperty('tools');
  });

  it('offers tools in Ollama format and reports the calls', async () => {
    const { calls, events } = await collect(
      ollama(fake.url).streamChat(request('llama3.2:fake', { tools })),
    );
    expect(calls).toEqual([{ id: 'call_1', name: 'list_tasks', input: { view: 'today' } }]);
    expect(events.at(-1)?.type).toBe('done');
    expect(chatBody()).toMatchObject({
      tools: [
        {
          type: 'function',
          function: {
            name: 'list_tasks',
            description: 'List tasks',
            parameters: tools[0].inputSchema,
          },
        },
      ],
    });
  });

  it('returns results as tool messages; toolChoice none withholds the tools', async () => {
    const { text, calls } = await collect(
      ollama(fake.url).streamChat(
        request('llama3.2:fake', { messages: toolHistory, tools, toolChoice: 'none' }),
      ),
    );
    expect(text).toBe('Tool results: {"total":0}');
    expect(calls).toEqual([]);
    const body = chatBody() as { messages: unknown[] };
    expect(body).not.toHaveProperty('tools');
    expect(body.messages.slice(2)).toEqual([
      {
        role: 'assistant',
        content: 'Let me check.',
        tool_calls: [{ function: { name: 'list_tasks', arguments: {} } }],
      },
      { role: 'tool', tool_name: 'list_tasks', content: '{"total":0}' },
    ]);
  });
});

describe('Anthropic tool calling', () => {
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

  it('reports tool support for configured models only, without a request', async () => {
    const p = anthropic(fake.url);
    expect(await p.supportsTools('claude-opus-5-5')).toBe(true);
    expect(await p.supportsTools('other-model')).toBe(false);
    expect((await p.listModels()).every((m) => m.tools)).toBe(true);
    expect(fake.requests).toHaveLength(0);
  });

  it('sends no tools unless offered', async () => {
    const { calls } = await collect(anthropic(fake.url).streamChat(request('claude-opus-5-5')));
    expect(calls).toEqual([]);
    expect(fake.requests[0].body).not.toHaveProperty('tools');
    expect(fake.requests[0].body).not.toHaveProperty('tool_choice');
  });

  it('offers tools and reports tool_use blocks as calls', async () => {
    const { calls, events } = await collect(
      anthropic(fake.url).streamChat(request('claude-opus-5-5', { tools })),
    );
    expect(calls).toEqual([
      { id: expect.stringMatching(/^toolu_/), name: 'list_tasks', input: { view: 'today' } },
    ]);
    expect(events.at(-1)).toMatchObject({ type: 'done', stopReason: 'tool_use' });
    expect(fake.requests[0].body).toMatchObject({
      tools: [
        { name: 'list_tasks', description: 'List tasks', input_schema: tools[0].inputSchema },
      ],
      tool_choice: { type: 'auto' },
    });
  });

  it('sends calls and results as content blocks; toolChoice none forbids calls', async () => {
    const { text, calls } = await collect(
      anthropic(fake.url).streamChat(
        request('claude-opus-5-5', { messages: toolHistory, tools, toolChoice: 'none' }),
      ),
    );
    expect(text).toBe('Tool results: {"total":0}');
    expect(calls).toEqual([]);
    const body = fake.requests[0].body as { messages: unknown[]; tool_choice: unknown };
    expect(body.tool_choice).toEqual({ type: 'none' });
    expect(body.messages.slice(1)).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Let me check.' },
          { type: 'tool_use', id: 'call_a', name: 'list_tasks', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_a', content: '{"total":0}', is_error: false },
        ],
      },
    ]);
  });
});
