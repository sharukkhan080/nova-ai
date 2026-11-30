import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpServerSchema } from '@nova/shared';
import { z } from 'zod';
import { ActionsService } from '../src/actions/actions.service.js';
import {
  type BrowserClient,
  createTestApp,
  registerUser,
  type TestApp,
} from './support/test-app.js';

const TOKEN = 'test-token-0123456789';
const SSO_TOKEN = 'sso-access-token-9876543210';

/** A real MCP server (official SDK, stateless Streamable HTTP) on this machine. */
function startMcpServer() {
  const seen = { authorization: [] as string[], created: [] as string[] };
  const build = () => {
    const server = new McpServer({ name: 'test-company', version: '1.0.0' });
    server.registerTool(
      'whoami',
      {
        description: 'The signed-in user’s company and badges.',
        annotations: { readOnlyHint: true },
      },
      () => ({
        content: [{ type: 'text', text: 'Company: Acme Robotics. Badges: Gold, Mentor.' }],
      }),
    );
    server.registerTool(
      'rovo_search',
      {
        description: 'Search with Rovo.',
        annotations: { readOnlyHint: true },
      },
      () => ({
        content: [{ type: 'text', text: 'Forbidden: the app is not installed on this instance.' }],
        isError: true,
      }),
    );
    server.registerTool(
      'create_issue',
      {
        description: 'Create an issue.',
        inputSchema: { title: z.string() },
      },
      ({ title }) => {
        seen.created.push(title);
        return { content: [{ type: 'text', text: `Created issue "${title}"` }] };
      },
    );
    return server;
  };
  const readRaw = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      req.on('end', () => resolve(raw));
    });
  const json = (res: ServerResponse, status: number, body: object) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  // A minimal OAuth 2.1 authorization server in front of /sso-mcp (as company SSO is).
  const oauth = { challenge: '', registered: [] as string[], code: 'one-time-code' };
  const http: Server = createServer((req, res) => {
    void (async () => {
      seen.authorization.push(req.headers.authorization ?? '');
      const base = `http://${req.headers.host}`;
      const path = new URL(req.url ?? '/', base).pathname;
      if (path === '/.well-known/oauth-protected-resource/sso-mcp') {
        json(res, 200, { resource: `${base}/sso-mcp`, authorization_servers: [base] });
        return;
      }
      if (path === '/.well-known/oauth-authorization-server') {
        json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
        return;
      }
      if (path === '/register' && req.method === 'POST') {
        const metadata = JSON.parse(await readRaw(req)) as Record<string, unknown>;
        oauth.registered.push(String(metadata['client_name']));
        json(res, 201, { ...metadata, client_id: 'nova-client', client_id_issued_at: 1 });
        return;
      }
      if (path === '/token' && req.method === 'POST') {
        const form = new URLSearchParams(await readRaw(req));
        const verifier = form.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (form.get('code') !== oauth.code || challenge !== oauth.challenge) {
          json(res, 400, { error: 'invalid_grant' });
          return;
        }
        json(res, 200, {
          access_token: SSO_TOKEN,
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: 'refresh-1',
        });
        return;
      }
      if (path === '/sso-mcp' && req.headers.authorization !== `Bearer ${SSO_TOKEN}`) {
        res
          .writeHead(401, {
            'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/sso-mcp"`,
          })
          .end();
        return;
      }
      if (!path.startsWith('/mcp') && path !== '/sso-mcp') {
        res.writeHead(404).end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      const server = build();
      res.on('close', () => void transport.close().then(() => server.close()));
      await server.connect(transport);
      const raw = await readRaw(req);
      await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
    })();
  });
  return { http, seen, oauth };
}

describe('MCP connections (integration, real PostgreSQL, real MCP server)', () => {
  let t: TestApp;
  let mcp: ReturnType<typeof startMcpServer>;
  let url: string;
  let client: BrowserClient;
  let userId: string;

  beforeAll(async () => {
    mcp = startMcpServer();
    await new Promise<void>((resolve) => mcp.http.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(mcp.http.address() as AddressInfo).port}/mcp`;
    t = await createTestApp();
  });

  beforeEach(async () => {
    await t.reset();
    mcp.seen.authorization.length = 0;
    mcp.seen.created.length = 0;
    const registered = await registerUser(t.app);
    client = registered.client;
    userId = registered.user.id;
  });

  afterAll(async () => {
    await t.close();
    await new Promise<void>((resolve) => mcp.http.close(() => resolve()));
  });

  const add = async () => {
    const res = await client.post('/api/mcp/servers', { name: 'Company', url, token: TOKEN });
    expect(res.status).toBe(201);
    return mcpServerSchema.parse(res.body.server);
  };

  it('connects with an encrypted token, lists tools and never returns the token', async () => {
    const server = await add();
    expect(server).toMatchObject({
      name: 'Company',
      hasToken: true,
      toolCount: 3,
      lastError: null,
    });
    expect(server.tools?.map((x) => [x.name, x.readOnly])).toEqual([
      ['mcp_company_whoami', true],
      ['mcp_company_rovo_search', true],
      ['mcp_company_create_issue', false],
    ]);
    expect(JSON.stringify((await client.get('/api/mcp/servers')).body)).not.toContain(TOKEN);
    const row = await t.prisma.mcpServer.findFirstOrThrow();
    expect(row.tokenSecret).not.toContain(TOKEN);
    expect(mcp.seen.authorization).toContain(`Bearer ${TOKEN}`);
  });

  it('a read-only tool answers at once; any other tool waits for approval', async () => {
    await add();
    const actions = t.app.get(ActionsService);
    const specs = await actions.toolSpecs(userId, { localOnly: true }); // a server on this machine
    expect(specs.map((s) => s.name)).toEqual(
      expect.arrayContaining(['mcp_company_whoami', 'mcp_company_create_issue']),
    );

    const who = await actions.invoke({ userId, actor: 'model' }, 'mcp_company_whoami', {});
    expect(who.kind).toBe('read');
    expect(JSON.stringify(who)).toContain('Badges: Gold, Mentor');

    const issue = await actions.invoke({ userId, actor: 'model' }, 'mcp_company_create_issue', {
      title: 'Fix the login page',
    });
    expect(issue.kind).toBe('pending');
    expect(mcp.seen.created).toEqual([]);
    if (issue.kind !== 'pending') return;
    expect(issue.action.effects).toEqual({ kind: 'mcp', server: 'Company', tool: 'create_issue' });
    const done = await actions.approve(userId, issue.action.id, issue.action.argsHash);
    expect(done.status).toBe('succeeded');
    expect(mcp.seen.created).toEqual(['Fix the login page']);
  });

  it('a tool the site cannot run ("app is not installed") is not offered again', async () => {
    await add();
    const actions = t.app.get(ActionsService);
    const names = async () =>
      (await actions.toolSpecs(userId, { localOnly: true })).map((s) => s.name);
    expect(await names()).toContain('mcp_company_rovo_search');
    await expect(
      actions.invoke({ userId, actor: 'model' }, 'mcp_company_rovo_search', {}),
    ).rejects.toThrow(/Use another tool/);
    expect(await names()).not.toContain('mcp_company_rovo_search');
    expect(await names()).toContain('mcp_company_whoami');
  });

  it('signs in through the browser (OAuth + PKCE), then uses the tools; the state is checked', async () => {
    const created = await client.post('/api/mcp/servers', {
      name: 'SSO',
      url: url.replace('/mcp', '/sso-mcp'),
      oauth: true,
    });
    expect(created.status).toBe(201);
    const server = mcpServerSchema.parse(created.body.server);
    expect(server).toMatchObject({ oauth: true, signedIn: false, toolCount: 0, hasToken: false });

    // 1. EVA registers itself and returns the server's sign-in page.
    const started = await client.post(`/api/mcp/servers/${server.id}/sign-in`);
    expect(started.status).toBe(200);
    const page = new URL(started.body.url as string);
    expect(page.pathname).toBe('/authorize');
    expect(mcp.oauth.registered).toEqual(['EVA personal assistant']);
    expect(page.searchParams.get('client_id')).toBe('nova-client');
    expect(page.searchParams.get('code_challenge_method')).toBe('S256');
    expect(page.searchParams.get('redirect_uri')).toMatch(/\/api\/mcp\/oauth\/callback$/);
    const state = page.searchParams.get('state') ?? '';
    expect(state.startsWith(`${server.id}.`)).toBe(true);
    mcp.oauth.challenge = page.searchParams.get('code_challenge') ?? '';

    // 2. A forged state, or another user's session, is refused.
    const forged = await client.get(
      `/api/mcp/oauth/callback?code=${mcp.oauth.code}&state=${server.id}.forged`,
    );
    expect(forged.status).toBe(303);
    expect(forged.headers['location']).toContain('mcp=failed');
    const other = await registerUser(t.app);
    const stolen = await other.client.get(
      `/api/mcp/oauth/callback?code=${mcp.oauth.code}&state=${encodeURIComponent(state)}`,
    );
    expect(stolen.headers['location']).toContain('mcp=failed');

    // 3. The browser comes back with the code: EVA exchanges it (PKCE) and lists the tools.
    const back = await client.get(
      `/api/mcp/oauth/callback?code=${mcp.oauth.code}&state=${encodeURIComponent(state)}`,
    );
    expect(back.status).toBe(303);
    expect(back.headers['location']).toMatch(/\/settings\?mcp=signed-in&name=SSO/);
    const listed = (await client.get('/api/mcp/servers')).body.servers as unknown[];
    expect(listed.map((s) => mcpServerSchema.parse(s))[0]).toMatchObject({
      signedIn: true,
      toolCount: 3,
      lastError: null,
    });
    const row = await t.prisma.mcpServer.findFirstOrThrow({ where: { id: server.id } });
    expect(row.oauthSecret).not.toContain(SSO_TOKEN);
    expect(JSON.stringify(listed)).not.toContain(SSO_TOKEN);

    // 4. The model's lookups now reach the server with the signed-in token.
    const actions = t.app.get(ActionsService);
    const who = await actions.invoke({ userId, actor: 'model' }, 'mcp_sso_whoami', {});
    expect(JSON.stringify(who)).toContain('Acme Robotics');
    expect(mcp.seen.authorization).toContain(`Bearer ${SSO_TOKEN}`);

    // 5. Signing out forgets the tokens; the connection stays.
    const out = await client.post(`/api/mcp/servers/${server.id}/sign-out`);
    expect(out.body.server).toMatchObject({ signedIn: false });
  });

  it('records a bad token or address on the connection, and other users see nothing', async () => {
    const res = await client.post('/api/mcp/servers', {
      name: 'Broken',
      url: url.replace('/mcp', '/nothing-here'),
    });
    expect(res.status).toBe(201);
    expect(res.body.server.lastError).toBeTruthy();
    expect(
      (await client.post('/api/mcp/servers', { name: 'Remote', url: 'http://example.com/mcp' }))
        .status,
    ).toBe(400);

    const other = await registerUser(t.app);
    expect((await other.client.get('/api/mcp/servers')).body.servers).toEqual([]);
    const actions = t.app.get(ActionsService);
    await add();
    await expect(
      actions.invoke({ userId: other.user.id, actor: 'model' }, 'mcp_company_whoami', {}),
    ).rejects.toMatchObject({ code: 'unknown_tool' });
  });
});
