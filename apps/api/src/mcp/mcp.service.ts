import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  type CreateMcpServerRequest,
  MCP_SERVERS_MAX,
  type McpServerView,
  type McpToolInfo,
  type UpdateMcpServerRequest,
} from '@nova/shared';
import type { Env } from '../config/env.schema.js';
import type { McpServer } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { connectionOfState, McpOAuthProvider, type OAuthData } from './mcp-oauth.js';
import { checkMcpUrl, McpUrlError } from './mcp-url.js';
import { SecretBox } from './secret-box.js';

const CONNECT_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 30_000;
/** Tool lists are cached this long per server. */
const TOOLS_CACHE_MS = 5 * 60_000;
/** A tool the service cannot run here is left out this long (see McpService.unavailable). */
const UNAVAILABLE_MS = 12 * 60 * 60_000;
/** Errors meaning "this tool cannot run on this site/account", not a bad request. */
const NOT_AVAILABLE = /\b(app|application|product|feature) is not (installed|enabled|available)\b/i;
const unavailableKey = (tool: McpTool) => `${tool.serverId}:${tool.serverTool}`;
/** Most MCP tools (the user's own connections) offered to a model per reply. */
export const MAX_MCP_TOOLS = 40;
/** Most tools read from the user's connections (the best MAX_MCP_TOOLS are offered). */
const MAX_MCP_TOOLS_READ = 200;
/** Longest tool output handed back to the model. */
const OUTPUT_MAX = 8000;

/** One MCP tool as EVA offers it. */
export interface McpTool extends McpToolInfo {
  serverId: string;
  serverName: string;
  inputSchema: Record<string, unknown>;
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'x';
const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/**
 * MCP connections (Model Context Protocol over Streamable HTTP). Each user
 * connects their own servers; their tools are offered to the model next to
 * EVA's own (named mcp_<server>_<tool>). Read-only tools (annotated
 * readOnlyHint) run at once; every other tool becomes a change that waits for
 * the user's approval. Tokens are encrypted at rest and never returned.
 *
 * Privacy: a server's tools are offered in cloud conversations, and in
 * local-only conversations only when the server runs on this machine or the
 * user explicitly allowed it (its arguments and results then reach that host).
 */
@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);
  private readonly box: SecretBox | null;
  private readonly allowLocal: boolean;
  /** Where the server's sign-in sends the browser back (through the web app's /api). */
  private readonly redirectUrl: string;
  private readonly cache = new Map<string, { at: number; tools: McpTool[] }>();
  /**
   * Tools the service said it cannot run here (e.g. Atlassian's Rovo search on a site
   * without Rovo: "the app is not installed"): not offered again until the time given.
   */
  private readonly unavailable = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    const key = config.get('NOVA_ENCRYPTION_KEY', { infer: true });
    this.box = key ? new SecretBox(key) : null;
    this.allowLocal = config.get('MCP_ALLOW_LOCAL_SERVERS', { infer: true });
    const origin = config.get('APP_ORIGIN', { infer: true }).replace(/\/+$/, '');
    this.redirectUrl = `${origin}/api/mcp/oauth/callback`;
  }

  async servers(userId: string): Promise<McpServerView[]> {
    const rows = await this.prisma.mcpServer.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.view(r));
  }

  async add(userId: string, input: CreateMcpServerRequest): Promise<McpServerView> {
    if ((await this.prisma.mcpServer.count({ where: { userId } })) >= MCP_SERVERS_MAX) {
      throw new ConflictException(`You can connect up to ${MCP_SERVERS_MAX} servers.`);
    }
    const { url } = await this.checkUrl(input.url);
    const name = input.name.trim();
    if (await this.prisma.mcpServer.findFirst({ where: { userId, name } })) {
      throw new ConflictException('You already have a connection with that name.');
    }
    const row = await this.prisma.mcpServer.create({
      data: {
        userId,
        name,
        url: url.toString(),
        host: url.host,
        tokenSecret: input.oauth ? null : this.sealToken(input.token),
        oauth: input.oauth ?? false,
        allowInLocal: input.allowInLocal ?? false,
      },
    });
    this.logger.log(`MCP server added: id=${row.id} host=${row.host} oauth=${row.oauth}`);
    // A browser sign-in comes first; there is nothing to check before it.
    return row.oauth ? this.view(row) : this.refresh(row);
  }

  async update(userId: string, id: string, input: UpdateMcpServerRequest): Promise<McpServerView> {
    const row = await this.owned(userId, id);
    const updated = await this.prisma.mcpServer.update({
      where: { id: row.id },
      data: {
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.allowInLocal !== undefined ? { allowInLocal: input.allowInLocal } : {}),
        ...(input.token !== undefined ? { tokenSecret: this.sealToken(input.token) } : {}),
      },
    });
    this.cache.delete(id);
    return input.token !== undefined ? this.refresh(updated) : this.view(updated);
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.mcpServer.deleteMany({ where: { id, userId } });
    if (count === 0) throw new NotFoundException('Connection not found');
    this.cache.delete(id);
  }

  /** Connects again and lists the server's tools (errors are recorded, not thrown). */
  async check(userId: string, id: string): Promise<McpServerView> {
    const row = await this.owned(userId, id);
    this.cache.delete(id);
    return this.refresh(row);
  }

  /**
   * Starts (or confirms) a browser sign-in: registers EVA with the server's
   * authorization server if needed and returns the address to open, or null
   * when the stored sign-in still works.
   */
  async signIn(userId: string, id: string): Promise<{ url: string | null; server: McpServerView }> {
    const row = await this.owned(userId, id);
    if (!row.oauth) throw new BadRequestException('This connection uses a token, not a sign-in.');
    const provider = this.provider(row);
    let result: string;
    try {
      result = await auth(provider, { serverUrl: row.url, fetchFn: this.safeFetch });
    } catch (error) {
      this.logger.warn(`MCP sign-in could not start: id=${row.id} host=${row.host}`);
      throw new BadRequestException(this.describeSignIn(error));
    }
    if (result === 'AUTHORIZED') {
      this.cache.delete(row.id);
      return { url: null, server: await this.refresh(await this.owned(userId, id)) };
    }
    const url = provider.authorizationUrl;
    if (!url || (url.protocol !== 'https:' && !this.isLocalHost(url.host))) {
      throw new BadRequestException('The server did not offer a usable sign-in page.');
    }
    return { url: url.toString(), server: this.view(row) };
  }

  /**
   * The browser came back from the server's sign-in: checks the state against
   * the one issued for this user's connection, exchanges the code (PKCE) and
   * lists the tools.
   */
  async completeSignIn(userId: string, code: string, state: string): Promise<McpServerView> {
    const id = connectionOfState(state);
    const row = id ? await this.prisma.mcpServer.findFirst({ where: { id, userId } }) : null;
    if (!row?.oauth) throw new BadRequestException('This sign-in does not belong to you.');
    const provider = this.provider(row);
    if (!provider.matchesState(state)) {
      throw new BadRequestException('This sign-in link has expired. Start it again.');
    }
    try {
      await auth(provider, {
        serverUrl: row.url,
        authorizationCode: code,
        fetchFn: this.safeFetch,
      });
    } catch (error) {
      this.logger.warn(`MCP sign-in failed: id=${row.id} host=${row.host}`);
      throw new BadRequestException(this.describeSignIn(error));
    }
    this.logger.log(`MCP signed in: id=${row.id} host=${row.host}`);
    this.cache.delete(row.id);
    return this.refresh(await this.owned(userId, row.id));
  }

  /** Forgets the sign-in (tokens and registration); the connection stays. */
  async signOut(userId: string, id: string): Promise<McpServerView> {
    const row = await this.owned(userId, id);
    const updated = await this.prisma.mcpServer.update({
      where: { id: row.id },
      data: { oauthSecret: null, toolCount: 0, lastError: null },
    });
    this.cache.delete(id);
    return this.view(updated);
  }

  /** The MCP tools to offer in a conversation (see the privacy rule above). */
  async toolsFor(userId: string, options: { localOnly: boolean }): Promise<McpTool[]> {
    const rows = await this.prisma.mcpServer.findMany({ where: { userId, enabled: true } });
    const own: McpTool[] = [];
    for (const row of rows) {
      if (options.localOnly && !row.allowInLocal && !this.isLocalHost(row.host)) continue;
      own.push(...(await this.cachedTools(row)).filter((t) => !this.isUnavailable(t)));
      if (own.length >= MAX_MCP_TOOLS_READ) break;
    }
    return own.slice(0, MAX_MCP_TOOLS_READ);
  }

  /** Finds one of the user's MCP tools by the name EVA offered. */
  async find(userId: string, name: string): Promise<McpTool | null> {
    if (!name.startsWith('mcp_')) return null;
    const rows = await this.prisma.mcpServer.findMany({ where: { userId, enabled: true } });
    for (const row of rows) {
      const tool = (await this.cachedTools(row)).find((t) => t.name === name);
      if (tool) return tool;
    }
    return null;
  }

  /** Calls a tool on its server. Output is untrusted text, bounded. */
  async call(
    userId: string,
    tool: McpTool,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const row = await this.owned(userId, tool.serverId);
    const result = await this.withClient(row, (client) =>
      client.callTool({ name: tool.serverTool, arguments: args }, undefined, {
        timeout: CALL_TIMEOUT_MS,
      }),
    );
    const content = Array.isArray(result.content) ? (result.content as unknown[]) : [];
    const text = content
      .map((part) => {
        const p = part as { type?: unknown; text?: unknown };
        return p.type === 'text' && typeof p.text === 'string' ? p.text : '';
      })
      .filter(Boolean)
      .join('\n');
    if (result.isError === true && NOT_AVAILABLE.test(text)) {
      this.unavailable.set(unavailableKey(tool), Date.now() + UNAVAILABLE_MS);
      return {
        text: clip(`${text}\n(This tool cannot run here. Use another tool for this.)`, OUTPUT_MAX),
        isError: true,
      };
    }
    return { text: clip(text || '(no text output)', OUTPUT_MAX), isError: result.isError === true };
  }

  private isUnavailable(tool: McpTool): boolean {
    const until = this.unavailable.get(unavailableKey(tool));
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    this.unavailable.delete(unavailableKey(tool));
    return false;
  }

  private async cachedTools(row: McpServer): Promise<McpTool[]> {
    const hit = this.cache.get(row.id);
    if (hit && Date.now() - hit.at < TOOLS_CACHE_MS) return hit.tools;
    try {
      const tools = await this.listTools(row);
      this.cache.set(row.id, { at: Date.now(), tools });
      return tools;
    } catch {
      this.cache.set(row.id, { at: Date.now(), tools: [] });
      return [];
    }
  }

  private async listTools(row: McpServer): Promise<McpTool[]> {
    const listed = await this.withClient(row, (client) => client.listTools());
    const seen = new Set<string>();
    return listed.tools.map((t) => {
      let name = clip(`mcp_${slug(row.name)}_${slug(t.name)}`, 64).replace(/…$/, '');
      while (seen.has(name)) name = `${name.slice(0, 60)}_${seen.size}`;
      seen.add(name);
      return {
        name,
        serverTool: t.name,
        serverId: row.id,
        serverName: row.name,
        description: clip(`[${row.name}] ${t.description ?? t.title ?? t.name}`, 600),
        readOnly: t.annotations?.readOnlyHint === true,
        inputSchema: t.inputSchema ?? { type: 'object' },
      };
    });
  }

  private async refresh(row: McpServer): Promise<McpServerView> {
    try {
      const tools = await this.listTools(row);
      this.cache.set(row.id, { at: Date.now(), tools });
      const updated = await this.prisma.mcpServer.update({
        where: { id: row.id },
        data: { toolCount: tools.length, lastError: null, checkedAt: new Date() },
      });
      return { ...this.view(updated), tools: tools.map(toInfo) };
    } catch (error) {
      const message = this.describe(error);
      this.logger.warn(`MCP check failed: id=${row.id} host=${row.host}`);
      const updated = await this.prisma.mcpServer.update({
        where: { id: row.id },
        data: { lastError: message, checkedAt: new Date(), toolCount: 0 },
      });
      return this.view(updated);
    }
  }

  private async withClient<T>(row: McpServer, fn: (client: Client) => Promise<T>): Promise<T> {
    let transport: StreamableHTTPClientTransport;
    if (row.oauth) {
      const provider = this.provider(row);
      if (!provider.tokens()) throw new UnauthorizedError('Sign in needed');
      // The provider adds the access token and refreshes it when it expires.
      transport = new StreamableHTTPClientTransport(new URL(row.url), {
        authProvider: provider,
        fetch: this.safeFetch,
      });
    } else {
      const token = row.tokenSecret ? this.openToken(row.tokenSecret) : null;
      transport = new StreamableHTTPClientTransport(new URL(row.url), {
        requestInit: token ? { headers: { authorization: `Bearer ${token}` } } : {},
      });
    }
    const client = new Client({ name: 'nova', version: '1.0.0' });
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
      return await fn(client);
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  private view(row: McpServer): McpServerView {
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      host: row.host,
      hasToken: !!row.tokenSecret,
      oauth: row.oauth,
      signedIn: row.oauth && !!this.oauthData(row).tokens,
      enabled: row.enabled,
      allowInLocal: row.allowInLocal,
      toolCount: row.toolCount,
      lastError: row.lastError,
      checkedAt: row.checkedAt?.toISOString() ?? null,
    };
  }

  private async owned(userId: string, id: string): Promise<McpServer> {
    const row = await this.prisma.mcpServer.findFirst({ where: { id, userId } });
    if (!row) throw new NotFoundException('Connection not found');
    return row;
  }

  private async checkUrl(raw: string) {
    try {
      return await checkMcpUrl(raw, this.allowLocal);
    } catch (error) {
      if (error instanceof McpUrlError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private sealToken(token: string | undefined): string | null {
    if (!token?.trim()) return null;
    if (!this.box) {
      throw new BadRequestException(
        'Tokens cannot be stored: set NOVA_ENCRYPTION_KEY on the server first.',
      );
    }
    return this.box.seal(token.trim());
  }

  private openToken(sealed: string): string {
    if (!this.box) throw new Error('No encryption key');
    return this.box.open(sealed);
  }

  /** The sign-in for a connection, persisting into its (encrypted) row. */
  private provider(row: McpServer): McpOAuthProvider {
    if (!this.box) {
      throw new BadRequestException(
        'Sign-ins cannot be stored: set NOVA_ENCRYPTION_KEY on the server first.',
      );
    }
    const box = this.box;
    return new McpOAuthProvider(row.id, this.redirectUrl, this.oauthData(row), async (data) => {
      await this.prisma.mcpServer.update({
        where: { id: row.id },
        data: { oauthSecret: box.seal(JSON.stringify(data)) },
      });
    });
  }

  private oauthData(row: McpServer): OAuthData {
    if (!row.oauthSecret || !this.box) return {};
    try {
      return JSON.parse(this.box.open(row.oauthSecret)) as OAuthData;
    } catch {
      return {}; // unreadable (e.g. the key changed): sign in again
    }
  }

  /**
   * Fetch for sign-in and OAuth connections: every address the server points
   * to (authorization server, token endpoint) must pass the same check as the
   * server itself, so a server cannot make EVA call into a private network.
   */
  private readonly safeFetch = async (url: string | URL, init?: RequestInit) => {
    await checkMcpUrl(url.toString(), this.allowLocal);
    return fetch(url, { ...init, redirect: 'manual' });
  };

  private describeSignIn(error: unknown): string {
    if (error instanceof McpUrlError) return `Sign-in refused: ${error.message}`;
    const text = error instanceof Error ? error.message : String(error);
    if (/register|registration/i.test(text)) {
      return 'The server did not let EVA register for sign-in (it may only allow approved apps).';
    }
    if (/invalid_grant|expired/i.test(text)) return 'The sign-in expired. Start it again.';
    if (/access_denied|unauthori[sz]ed_client|forbidden|403/i.test(text)) {
      return 'Your account is not allowed to use this server (check your licence or groups).';
    }
    return 'Sign-in failed. Try again, or check that your account can use this server.';
  }

  private isLocalHost(host: string): boolean {
    return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
  }

  /** A short, user-safe reason (never the token or full address). */
  private describe(error: unknown): string {
    if (error instanceof UnauthorizedError) return 'Sign in needed (Sign in with browser).';
    const text = error instanceof Error ? error.message : String(error);
    if (/401|unauthori[sz]ed/i.test(text)) return 'The server refused the token (401). Check it.';
    if (/403|forbidden/i.test(text)) return 'The token is not allowed to do this (403).';
    if (/404/.test(text)) return 'No MCP server at that address (404).';
    if (/timed? ?out|timeout/i.test(text)) return 'The server took too long to respond.';
    if (/ENOTFOUND|ECONNREFUSED|fetch failed/i.test(text)) return 'Could not reach the server.';
    return 'The server could not be used right now.';
  }
}

function toInfo(t: McpTool): McpToolInfo {
  return {
    name: t.name,
    serverTool: t.serverTool,
    description: t.description,
    readOnly: t.readOnly,
  };
}
