import * as z from 'zod/mini';

/** Most MCP servers one user can connect. */
export const MCP_SERVERS_MAX = 10;

/** How a connection proves who you are. */
export type McpAuth = 'token' | 'oauth';

/**
 * Ready-made connections. `token`: the user pastes a token. `oauth`: the user
 * signs in through the browser (the server's own sign-in, e.g. company SSO).
 */
export const MCP_PRESETS: readonly {
  id: string;
  name: string;
  url: string;
  auth: McpAuth;
  tokenLabel?: string;
  help: string;
}[] = [
  {
    id: 'github',
    name: 'GitHub',
    url: 'https://api.githubcopilot.com/mcp/',
    auth: 'token',
    tokenLabel: 'GitHub personal access token',
    help:
      'Create a fine-grained token at github.com → Settings → Developer settings → Personal ' +
      'access tokens, with read access to what EVA may see (and write access only if you want ' +
      'EVA to propose changes).',
  },
];

export const mcpToolInfoSchema = z.object({
  /** The name EVA's model sees (mcp_<server>_<tool>). */
  name: z.string(),
  /** The server's own tool name. */
  serverTool: z.string(),
  description: z.string(),
  /** Read-only tools run at once; anything else waits for approval. */
  readOnly: z.boolean(),
});

/** A connected server as the API shows it. The token is never returned. */
export const mcpServerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  url: z.string(),
  host: z.string(),
  hasToken: z.boolean(),
  /** Signs in through the browser instead of a token. */
  oauth: z.boolean(),
  /** OAuth only: signed in (tokens held, refreshed automatically). */
  signedIn: z.boolean(),
  enabled: z.boolean(),
  allowInLocal: z.boolean(),
  toolCount: z.number(),
  lastError: z.nullable(z.string()),
  checkedAt: z.nullable(z.iso.datetime()),
  tools: z.optional(z.array(mcpToolInfoSchema)),
});

export const mcpServerListSchema = z.object({ servers: z.array(mcpServerSchema) });

const serverName = z
  .string()
  .check(z.trim(), z.minLength(1), z.maxLength(40), z.regex(/^[\p{L}\p{N} ._-]+$/u));

export const createMcpServerRequestSchema = z.strictObject({
  name: serverName,
  url: z.string().check(z.trim(), z.minLength(1), z.maxLength(2048)),
  /** Bearer token; empty or absent: none (it can be added later). */
  token: z.optional(z.string().check(z.trim(), z.maxLength(4096))),
  /** Sign in through the browser (OAuth) instead of a token. */
  oauth: z.optional(z.boolean()),
  allowInLocal: z.optional(z.boolean()),
});

/** Starting a browser sign-in: open `url`; or already signed in. */
export const mcpSignInResponseSchema = z.object({
  url: z.nullable(z.string()),
  server: mcpServerSchema,
});

export const updateMcpServerRequestSchema = z.strictObject({
  enabled: z.optional(z.boolean()),
  allowInLocal: z.optional(z.boolean()),
  /** A new token; an empty string removes it. */
  token: z.optional(z.string().check(z.trim(), z.maxLength(4096))),
});

export type McpToolInfo = z.infer<typeof mcpToolInfoSchema>;
export type McpServerView = z.infer<typeof mcpServerSchema>;
export type CreateMcpServerRequest = z.input<typeof createMcpServerRequestSchema>;
export type McpSignInResponse = z.infer<typeof mcpSignInResponseSchema>;
export type UpdateMcpServerRequest = z.input<typeof updateMcpServerRequestSchema>;
