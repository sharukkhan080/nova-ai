/**
 * Deterministic stand-ins for Ollama (NDJSON) and the Anthropic Messages API
 * (SSE), used by adapter tests and the browser E2E suite. They implement just
 * enough of each wire format for the real adapters/SDK to talk to them, and
 * record every request so tests can prove which provider received content.
 *
 * Behaviour is driven by markers in the last user message:
 *   [slow]          stream ~100 words slowly (for cancellation tests)
 *   [fail-midstream] send a few chunks, then break the connection
 *   [fail-upstream]  fail before streaming (Ollama 500 / Anthropic 529)
 *   [call NAME {json}]  when tools are offered: call tool NAME with that input
 *                   (several markers = several calls in one round); after the
 *                   tool results come back, reply "Tool results: <results>"
 *   [loop]          when tools are offered: call list_tasks on every round
 *   EVA memory extraction step (in the system prompt)
 *                   reply with JSON suggestions: one per "remember: <text>" in the transcript
 * Otherwise the reply is "Echo: <last user message>".
 *
 * Tool support (Ollama /api/show): models whose name contains "qwen" report no
 * "tools" capability; all others do.
 *
 * Run standalone (E2E):  node test/fakes/fake-llm-servers.ts <ollamaPort> <anthropicPort>
 * Self-contained on purpose (no relative imports) so Node can run it directly.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
  /** anthropic-beta header, if any (API keys are never recorded). */
  beta: string | null;
}

export interface FakeServer {
  url: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

interface ChatMessageBody {
  role: string;
  content: unknown;
}

interface ChatBody {
  model?: string;
  system?: unknown;
  messages?: ChatMessageBody[];
  tools?: { name?: string; function?: { name?: string } }[];
  tool_choice?: { type?: string };
}

interface PlannedCall {
  name: string;
  input: unknown;
}

interface ReplyPlan {
  words: string[];
  delayMs: number;
  calls: PlannedCall[];
}

const EXTRACTION_MARKER = 'NOVA memory extraction step';
const TASK_SUGGESTION_MARKER = 'NOVA task suggestion step';
const PLANNING_ASSIST_MARKER = 'NOVA planning assistant';

function systemText(body: ChatBody): string {
  if (typeof body.system === 'string') return body.system;
  const system = body.messages?.find((m) => m.role === 'system');
  return typeof system?.content === 'string' ? system.content : '';
}

/** Tool names the request offers (none when tool_choice is "none"). */
function offeredTools(body: ChatBody): string[] {
  if (body.tool_choice?.type === 'none') return [];
  return (body.tools ?? [])
    .map((t) => t.name ?? t.function?.name)
    .filter((n): n is string => typeof n === 'string');
}

function isToolResultMessage(m: ChatMessageBody): boolean {
  if (m.role === 'tool') return true;
  return (
    m.role === 'user' &&
    Array.isArray(m.content) &&
    m.content.some((b: { type?: unknown }) => b.type === 'tool_result')
  );
}

/** Contents of the tool results at the end of the conversation, if it ends with them. */
function trailingToolResults(body: ChatBody): string[] | null {
  const messages = body.messages ?? [];
  const results: string[] = [];
  for (let i = messages.length - 1; i >= 0 && isToolResultMessage(messages[i]); i--) {
    const m = messages[i];
    if (typeof m.content === 'string') results.unshift(m.content);
    else if (Array.isArray(m.content)) {
      for (const b of m.content as { content?: unknown }[]) {
        if (typeof b.content === 'string') results.push(b.content);
      }
    }
  }
  return results.length > 0 ? results : null;
}

function toolMarkers(text: string): PlannedCall[] {
  return [...text.matchAll(/\[call ([a-z_]+)(?: (\{[^\]]*\}))?\]/g)].map((m) => {
    let input: unknown = {};
    if (m[2]) {
      try {
        input = JSON.parse(m[2]) as unknown;
      } catch {
        input = m[2];
      }
    }
    return { name: m[1], input };
  });
}

/** Memory-extraction requests get JSON; everything else follows the marker rules. */
function replyPlan(body: ChatBody): ReplyPlan {
  if (systemText(body).includes(EXTRACTION_MARKER)) {
    const transcript = lastUserText(body);
    const memories = [...transcript.matchAll(/remember: ([^\n.]+)/gi)].map((m) => ({
      content: m[1].trim(),
      category: 'preference',
      replaces: null,
    }));
    return { words: [JSON.stringify({ memories })], delayMs: 0, calls: [] };
  }
  if (systemText(body).includes(TASK_SUGGESTION_MARKER)) {
    const tasks = [...lastUserText(body).matchAll(/todo: ([^\n.]+)/gi)].map((m) => ({
      title: m[1].trim(),
      priority: 'medium',
      dueDate: null,
      goal: null,
    }));
    return { words: [JSON.stringify({ tasks })], delayMs: 0, calls: [] };
  }
  if (systemText(body).includes(PLANNING_ASSIST_MARKER)) {
    return {
      words: [JSON.stringify({ summary: 'Fake planning summary from your facts.', changes: [] })],
      delayMs: 0,
      calls: [],
    };
  }

  const text = lastUserText(body);
  const offered = offeredTools(body);
  const results = trailingToolResults(body);
  if (offered.length > 0 && text.includes('[loop]')) {
    return { words: ['Checking again. '], delayMs: 0, calls: [{ name: 'list_tasks', input: {} }] };
  }
  if (results) {
    return { words: `Tool results: ${results.join(' | ')}`.split(/(?<= )/), delayMs: 5, calls: [] };
  }
  const markers = toolMarkers(text);
  if (offered.length > 0 && markers.length > 0) {
    return { words: ['Let me check. '], delayMs: 0, calls: markers };
  }
  return { ...plan(text), calls: [] };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The last user-written text (tool-result turns are skipped). */
function lastUserText(body: ChatBody): string {
  const users = [...(body.messages ?? [])]
    .reverse()
    .filter((m) => m.role === 'user' && !isToolResultMessage(m));
  const last = users[0];
  if (!last) return '';
  // EVA's per-reply <context> block (Ollama) is not the user's words.
  if (typeof last.content === 'string')
    return last.content.replace(/^<context>[\s\S]*?<\/context>\n\n/, '');
  if (Array.isArray(last.content)) {
    return last.content
      .map((block: { text?: unknown }) => (typeof block.text === 'string' ? block.text : ''))
      .join('');
  }
  return '';
}

function plan(text: string): { words: string[]; delayMs: number } {
  if (text.includes('[slow]')) {
    return { words: Array.from({ length: 100 }, (_, i) => `word${i} `), delayMs: 100 };
  }
  return { words: `Echo: ${text}`.split(/(?<= )/), delayMs: 10 };
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as unknown) : null;
}

function listen(
  port: number,
  handler: (req: IncomingMessage, res: ServerResponse, body: unknown) => Promise<void>,
  requests: RecordedRequest[],
): Promise<FakeServer> {
  const server: Server = createServer((req, res) => {
    void (async () => {
      const path = (req.url ?? '/').split('?')[0] ?? '/';
      if (path === '/__requests') {
        if (req.method === 'DELETE') requests.length = 0;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ requests }));
        return;
      }
      const body = req.method === 'POST' ? await readBody(req) : null;
      const beta = req.headers['anthropic-beta'];
      requests.push({
        method: req.method ?? 'GET',
        path,
        body,
        beta: typeof beta === 'string' ? beta : null,
      });
      await handler(req, res, body);
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      resolve({
        url: `http://127.0.0.1:${actualPort}`,
        requests,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

const OLLAMA_MODELS = ['llama3.2:fake', 'qwen2.5:fake'];

/** An iCal calendar with one event late today (UTC) and an all-day event tomorrow. */
function fakeCalendar(): string {
  const day = (offset: number) => {
    const d = new Date(Date.now() + offset * 86_400_000);
    return d.toISOString().slice(0, 10).replace(/-/g, '');
  };
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EVA fake//EN',
    'BEGIN:VEVENT',
    'UID:review@fake',
    'SUMMARY:Design review',
    `DTSTART:${day(0)}T233000Z`,
    `DTEND:${day(0)}T235500Z`,
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:offsite@fake',
    'SUMMARY:Team offsite',
    `DTSTART;VALUE=DATE:${day(1)}`,
    `DTEND;VALUE=DATE:${day(2)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/** Fake Ollama: /api/version, /api/tags, /api/show and streaming /api/chat (NDJSON). */
export function startFakeOllama(port = 0): Promise<FakeServer> {
  const requests: RecordedRequest[] = [];
  return listen(
    port,
    async (req, res, body) => {
      const path = (req.url ?? '/').split('?')[0];
      if (path === '/api/version') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ version: '0.0.0-fake' }));
        return;
      }
      // Not part of Ollama: a test calendar (iCal) for the browser tests, always "today".
      if (path === '/calendar/secret.ics') {
        res.writeHead(200, { 'content-type': 'text/calendar' });
        res.end(fakeCalendar());
        return;
      }
      if (path === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: OLLAMA_MODELS.map((name) => ({ name })) }));
        return;
      }
      if (path === '/api/show' && req.method === 'POST') {
        const model = (body as { model?: string } | null)?.model ?? '';
        if (!OLLAMA_MODELS.includes(model)) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'model not found' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            capabilities: model.includes('qwen') ? ['completion'] : ['completion', 'tools'],
          }),
        );
        return;
      }
      if (path !== '/api/chat' || req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      const chat = body as ChatBody;
      const text = lastUserText(chat);
      if (text.includes('[fail-upstream]')) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'fake upstream failure' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const { words, delayMs, calls } = replyPlan(chat);
      for (const [i, word] of words.entries()) {
        if (res.destroyed) return;
        res.write(
          `${JSON.stringify({ model: chat.model, message: { role: 'assistant', content: word }, done: false })}\n`,
        );
        if (text.includes('[fail-midstream]') && i === 2) {
          res.socket?.destroy();
          return;
        }
        await sleep(delayMs);
      }
      if (calls.length > 0) {
        res.write(
          `${JSON.stringify({
            model: chat.model,
            message: {
              role: 'assistant',
              content: '',
              tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.input } })),
            },
            done: false,
          })}\n`,
        );
      }
      res.end(
        `${JSON.stringify({ model: chat.model, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 7, eval_count: words.length })}\n`,
      );
    },
    requests,
  );
}

/** Fake Anthropic Messages API: POST /v1/messages with `stream: true` (SSE). */
export function startFakeAnthropic(port = 0): Promise<FakeServer> {
  const requests: RecordedRequest[] = [];
  let toolUseCounter = 0;
  return listen(
    port,
    async (req, res, body) => {
      const path = (req.url ?? '/').split('?')[0];
      if (path !== '/v1/messages' || req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      if (!req.headers['x-api-key']) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'authentication_error', message: 'missing key' },
          }),
        );
        return;
      }
      const chat = body as ChatBody;
      const text = lastUserText(chat);
      if (text.includes('[fail-upstream]')) {
        res.writeHead(529, { 'content-type': 'application/json', 'x-should-retry': 'false' });
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'overloaded_error', message: 'Overloaded' },
          }),
        );
        return;
      }
      const model = chat.model ?? 'unknown';
      const send = (event: string, data: unknown) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      send('message_start', {
        type: 'message_start',
        message: {
          id: 'msg_fake',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 11, output_tokens: 0 },
        },
      });
      send('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      });
      const { words, delayMs, calls } = replyPlan(chat);
      for (const [i, word] of words.entries()) {
        if (res.destroyed) return;
        send('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: word },
        });
        if (text.includes('[fail-midstream]') && i === 2) {
          res.socket?.destroy();
          return;
        }
        await sleep(delayMs);
      }
      send('content_block_stop', { type: 'content_block_stop', index: 0 });
      for (const [i, call] of calls.entries()) {
        const index = i + 1;
        send('content_block_start', {
          type: 'content_block_start',
          index,
          content_block: {
            type: 'tool_use',
            id: `toolu_fake_${++toolUseCounter}`,
            name: call.name,
            input: {},
          },
        });
        send('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.input) },
        });
        send('content_block_stop', { type: 'content_block_stop', index });
      }
      send('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: calls.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: words.length },
      });
      send('message_stop', { type: 'message_stop' });
      res.end();
    },
    requests,
  );
}

async function main(): Promise<void> {
  const [ollamaPort, anthropicPort] = process.argv.slice(2).map(Number);
  const ollama = await startFakeOllama(ollamaPort ?? 11435);
  const anthropic = await startFakeAnthropic(anthropicPort ?? 11436);
  console.log(`fake ollama on ${ollama.url}, fake anthropic on ${anthropic.url}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
