import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Test } from '@nestjs/testing';
import { XSRF_COOKIE_NAME, XSRF_HEADER_NAME } from '@nova/shared';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { AnthropicProvider } from '../../src/ai/anthropic.provider.js';
import { EmbeddingService } from '../../src/ai/embedding.service.js';
import type { LlmProvider } from '../../src/ai/llm-provider.js';
import { OllamaProvider } from '../../src/ai/ollama.provider.js';
import { AppModule } from '../../src/app.module.js';
import { Clock } from '../../src/common/clock.js';
import { APP_OPTIONS, configureApp } from '../../src/app.setup.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { SarvamService } from '../../src/voice/sarvam.service.js';
import { resetTestDatabase } from './test-database.js';

export const APP_ORIGIN = 'http://localhost:4200';
export const SESSION_COOKIE = 'nova_session';

export interface TestApp {
  app: INestApplication;
  prisma: PrismaService;
  /** Base URL of the listening server (for raw fetch, e.g. streaming tests). */
  baseUrl: string;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export interface TestAppOptions {
  /** Replace the real AI adapters (e.g. with `ScriptedProvider` spies). */
  providers?: { ollama?: LlmProvider; anthropic?: LlmProvider };
  /** Pin "now" for planning, reminders and the scheduler. */
  clock?: FixedClock;
  /** Replace the local embedding model (long-term recall). */
  embeddings?: Pick<EmbeddingService, 'embed'>;
  /** Replace the cloud voice client (e.g. one pointed at a local stand-in server). */
  sarvam?: SarvamService;
}

/** A clock tests can set and advance. */
export class FixedClock extends Clock {
  constructor(public current: Date) {
    super();
  }

  override now(): Date {
    return new Date(this.current);
  }

  set(iso: string): void {
    this.current = new Date(iso);
  }
}

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.providers?.ollama)
    builder.overrideProvider(OllamaProvider).useValue(options.providers.ollama);
  if (options.providers?.anthropic) {
    builder.overrideProvider(AnthropicProvider).useValue(options.providers.anthropic);
  }
  if (options.clock) builder.overrideProvider(Clock).useValue(options.clock);
  if (options.embeddings) builder.overrideProvider(EmbeddingService).useValue(options.embeddings);
  if (options.sarvam) builder.overrideProvider(SarvamService).useValue(options.sarvam);
  const moduleRef = await builder.compile();
  const app = configureApp(moduleRef.createNestApplication({ ...APP_OPTIONS, logger: false }));
  // Listen on a real port so tests can also stream (and disconnect) with fetch.
  await app.listen(0, '127.0.0.1');
  const address = (app.getHttpServer() as Server).address() as AddressInfo;
  const prisma = app.get(PrismaService);
  return {
    app,
    prisma,
    baseUrl: `http://127.0.0.1:${address.port}`,
    reset: () => resetTestDatabase(prisma),
    close: () => app.close(),
  };
}

export interface SseEvent {
  event: string;
  data: unknown;
}

/** Parses a complete `text/event-stream` body (comments/heartbeats ignored). */
export function parseSse(text: string): SseEvent[] {
  return text
    .split('\n\n')
    .map((block) => block.split('\n').filter((line) => line && !line.startsWith(':')))
    .filter((lines) => lines.length > 0)
    .map((lines) => ({
      event: lines.find((l) => l.startsWith('event: '))?.slice(7) ?? 'message',
      data: JSON.parse(
        lines
          .filter((l) => l.startsWith('data: '))
          .map((l) => l.slice(6))
          .join('\n'),
      ) as unknown,
    }));
}

/** Parses `Set-Cookie` headers into name -> { value, attributes }. */
export function setCookies(res: request.Response): Map<string, { value: string; attrs: string }> {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const map = new Map<string, { value: string; attrs: string }>();
  for (const line of raw ?? []) {
    const [pair = '', ...attrs] = line.split(';');
    const index = pair.indexOf('=');
    map.set(pair.slice(0, index).trim(), {
      value: decodeURIComponent(pair.slice(index + 1)),
      attrs: attrs.join(';').trim(),
    });
  }
  return map;
}

/**
 * A browser-like client: keeps cookies (supertest agent) and, like Angular,
 * copies the XSRF cookie into the X-XSRF-TOKEN header and sends the app Origin
 * on state-changing requests.
 */
export class BrowserClient {
  readonly agent: TestAgent;
  xsrf?: string;

  constructor(app: INestApplication) {
    this.agent = request.agent(app.getHttpServer());
  }

  /** Performs session restoration, which also issues the XSRF cookie. */
  async open(): Promise<request.Response> {
    return this.capture(await this.agent.get('/api/auth/session'));
  }

  get(url: string): Promise<request.Response> {
    return this.agent.get(url).then((res) => this.capture(res));
  }

  post(url: string, body?: object): Promise<request.Response> {
    return this.unsafe(this.agent.post(url), body);
  }

  patch(url: string, body?: object): Promise<request.Response> {
    return this.unsafe(this.agent.patch(url), body);
  }

  /** A multipart upload (e.g. recorded audio) with extra form fields. */
  upload(
    url: string,
    file: { field: string; data: Buffer; filename: string; contentType: string },
    fields: Record<string, string> = {},
  ): Promise<request.Response> {
    const req = this.agent.post(url).set('Origin', APP_ORIGIN);
    if (this.xsrf) req.set(XSRF_HEADER_NAME, this.xsrf);
    for (const [name, value] of Object.entries(fields)) void req.field(name, value);
    void req.attach(file.field, file.data, {
      filename: file.filename,
      contentType: file.contentType,
    });
    return req.then((res) => this.capture(res));
  }

  delete(url: string): Promise<request.Response> {
    return this.unsafe(this.agent.delete(url));
  }

  private async unsafe(req: request.Test, body?: object): Promise<request.Response> {
    req.set('Origin', APP_ORIGIN);
    if (this.xsrf) req.set(XSRF_HEADER_NAME, this.xsrf);
    return this.capture(await (body ? req.send(body) : req));
  }

  private capture(res: request.Response): request.Response {
    const cookies = setCookies(res);
    const xsrf = cookies.get(XSRF_COOKIE_NAME);
    if (xsrf) this.xsrf = xsrf.value;
    const session = cookies.get(SESSION_COOKIE);
    if (session) this.sessionToken = session.value || undefined;
    return res;
  }

  /** The raw session token this client currently holds (as last set by the server). */
  sessionToken?: string;
}

/** Sends a request carrying an explicit session token, bypassing any cookie jar. */
export function withSessionToken(app: INestApplication, token: string) {
  const server = app.getHttpServer() as Parameters<typeof request>[0];
  return {
    get: (url: string) => request(server).get(url).set('Cookie', `${SESSION_COOKIE}=${token}`),
  };
}

/** Registers a user through the API and returns a signed-in client. */
export async function registerUser(
  app: INestApplication,
  overrides: Partial<{
    email: string;
    password: string;
    displayName: string;
    /** Keep the product default (autonomy on). Tests default to asking for every change. */
    autonomy: boolean;
  }> = {},
): Promise<{ client: BrowserClient; user: { id: string; email: string; displayName: string } }> {
  const client = new BrowserClient(app);
  await client.open();
  const res = await client.post('/api/auth/register', {
    email: overrides.email ?? `user-${crypto.randomUUID()}@example.com`,
    password: overrides.password ?? 'correct horse battery staple',
    displayName: overrides.displayName ?? 'Test User',
  });
  if (res.status !== 201) {
    throw new Error(`registration failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const body = res.body as { user: { id: string; email: string; displayName: string } };
  if (!overrides.autonomy) {
    const off = await client.patch('/api/autonomy', {
      autoSaveMemories: false,
      autoCreatePlans: false,
    });
    if (off.status !== 200) throw new Error(`autonomy setup failed: ${off.status}`);
  }
  return { client, user: body.user };
}
