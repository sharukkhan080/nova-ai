import { z } from 'zod';

const postgresUrl = z
  .url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// or postgresql:// URL' })
  .describe('PostgreSQL connection string');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Comma-separated list, trimmed, empty entries removed. */
const csv = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().regex(/^[\w.:/-]{1,128}$/)).min(1));

const minutes = (fallback: number) => z.coerce.number().int().min(1).default(fallback);
const positiveInt = (fallback: number) => z.coerce.number().int().min(1).default(fallback);

/**
 * Environment variables the API reads. Values are validated once at startup and
 * the process refuses to boot if any are missing or malformed.
 *
 * Only variables used by the current milestone belong here. Cloud AI
 * credentials are only required when that provider is explicitly enabled, so a
 * local-only install (and every test that does not need them) runs without them.
 */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(3100),
    DATABASE_URL: postgresUrl,
    DATABASE_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(3000),

    /** Browser origin of the web app; unsafe requests from any other origin are refused. */
    APP_ORIGIN: z.url({ protocol: /^https?$/ }).default('http://localhost:4200'),
    /** Defaults to true in production; must stay true there. */
    SESSION_COOKIE_SECURE: z.stringbool().optional(),
    SESSION_IDLE_TTL_MINUTES: minutes(7 * 24 * 60),
    SESSION_ABSOLUTE_TTL_MINUTES: minutes(30 * 24 * 60),
    SESSION_ROTATION_MINUTES: minutes(15),

    AUTH_RATE_LIMIT_WINDOW_SECONDS: positiveInt(15 * 60),
    /** Login + registration attempts per client IP per window. */
    AUTH_RATE_LIMIT_PER_IP: positiveInt(30),
    /** Login + registration attempts per email address per window. */
    AUTH_RATE_LIMIT_PER_ACCOUNT: positiveInt(10),

    /** Chat messages + retries per user per minute. */
    CHAT_RATE_LIMIT_PER_MINUTE: positiveInt(20),
    /** Most recent messages sent to the model as context. */
    CHAT_HISTORY_MAX_MESSAGES: positiveInt(50),
    /** Longest a reply may take, including every tool round. */
    CHAT_REPLY_TIME_LIMIT_SECONDS: z.coerce.number().int().min(5).max(600).default(180),

    /** Local provider. Must point at this machine: local-only conversations rely on it. */
    OLLAMA_ENABLED: z.stringbool().default(true),
    OLLAMA_BASE_URL: z
      .url({ protocol: /^http$/, error: 'must be an http:// URL' })
      .default('http://127.0.0.1:11434')
      .refine((url) => LOOPBACK_HOSTS.has(new URL(url).hostname), {
        message: 'must point at this machine (127.0.0.1, localhost or ::1)',
      }),
    /** Context window for local chat models (Ollama's own default, 4096, cuts NOVA's prompt). */
    OLLAMA_NUM_CTX: z.coerce.number().int().min(2048).max(131_072).default(8192),
    /** How long Ollama keeps a model loaded after a request (e.g. 30m, 2h; -1 = always). */
    OLLAMA_KEEP_ALIVE: z
      .string()
      .regex(/^(-1|\d+(s|m|h)?)$/, 'must be like 30m, 2h, 600 or -1')
      .default('30m'),

    /** Cloud provider. Off unless explicitly enabled; then the API key is required. */
    ANTHROPIC_ENABLED: z.stringbool().default(false),
    ANTHROPIC_API_KEY: z.string().optional(),
    /** Optional API base URL override (e.g. a gateway). Defaults to Anthropic's API. */
    ANTHROPIC_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
    /**
     * A bearer token for a gateway at ANTHROPIC_BASE_URL (e.g. an LLM proxy on this
     * machine), used instead of ANTHROPIC_API_KEY.
     */
    ANTHROPIC_AUTH_TOKEN: z.string().optional(),
    ANTHROPIC_MODELS: csv('claude-haiku-5-5,claude-sonnet-5-5,claude-opus-5-5'),
    ANTHROPIC_MAX_TOKENS: z.coerce.number().int().min(256).max(128_000).default(64_000),
    /** In-process reminder scheduler (one API instance; see README). */
    REMINDER_SCHEDULER_ENABLED: z.stringbool().default(true),
    REMINDER_POLL_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
    /** Marks unapproved actions as expired once their approval window ends. */
    ACTION_EXPIRY_SWEEP_ENABLED: z.stringbool().default(true),
    ACTION_EXPIRY_SWEEP_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),

    /** Long-term recall: local embeddings (Ollama) of what you said, summaries and memories. */
    RECALL_ENABLED: z.stringbool().default(true),
    RECALL_INTERVAL_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
    OLLAMA_EMBED_MODEL: z.string().min(1).max(100).default('nomic-embed-text'),
    /** Local model that writes conversation summaries; empty: the first installed model. */
    OLLAMA_SUMMARY_MODEL: z.string().max(100).default(''),

    /**
     * Encrypts stored secrets (MCP tokens): 32 random bytes, base64. Without it,
     * MCP servers can only be added without a token. Required in production.
     */
    NOVA_ENCRYPTION_KEY: z
      .string()
      .optional()
      .refine((v) => v === undefined || Buffer.from(v, 'base64').length === 32, {
        message: 'must be 32 random bytes, base64 (e.g. openssl rand -base64 32)',
      }),
    /** Allow MCP servers on this machine (http://localhost). Remote servers must use https. */
    MCP_ALLOW_LOCAL_SERVERS: z.stringbool().default(false),
    /**
     * Google Calendar and Gmail (optional): an OAuth client of type "Web application" from
     * Google Cloud. Without both, the Google connection is not offered.
     */
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    /** Must match an "Authorized redirect URI" of that client exactly. */
    GOOGLE_REDIRECT_URI: z.url().default('http://localhost:3100/api/google/callback'),

    /**
     * Cloud voice (Sarvam AI): speech-to-text and text-to-speech for cloud-allowed
     * conversations when the user picks it. Without a key it is simply not offered.
     */
    SARVAM_API_KEY: z.string().max(512).default(''),
    SARVAM_BASE_URL: z.url({ protocol: /^https?$/ }).default('https://api.sarvam.ai'),
    SARVAM_STT_MODEL: z.string().max(40).default('saaras:v3'),
    SARVAM_STT_MODE: z.enum(['transcribe', 'codemix', 'verbatim']).default('transcribe'),
    SARVAM_TTS_MODEL: z.string().max(40).default('bulbul:v4-flash'),
    SARVAM_TTS_SPEAKER: z.string().max(60).default('amelia_en_conversational'),

    /** Calendar subscriptions: background sync of every subscribed iCal address. */
    CALENDAR_SYNC_ENABLED: z.stringbool().default(true),
    CALENDAR_SYNC_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
    /** Tests only: allow http:// and private/loopback calendar hosts. Refused in production. */
    CALENDAR_ALLOW_PRIVATE_HOSTS: z.stringbool().default(false),

    /** Let Anthropic retry a refused request on another Claude model (recorded per message). */
    ANTHROPIC_REFUSAL_FALLBACK: z.stringbool().default(true),
  })
  .transform(({ SESSION_COOKIE_SECURE, ...env }) => ({
    ...env,
    SESSION_COOKIE_SECURE: SESSION_COOKIE_SECURE ?? env.NODE_ENV === 'production',
  }))
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.NOVA_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['NOVA_ENCRYPTION_KEY'],
        message: 'is required in production (openssl rand -base64 32)',
      });
    }
    if (env.NODE_ENV === 'production' && env.CALENDAR_ALLOW_PRIVATE_HOSTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALENDAR_ALLOW_PRIVATE_HOSTS'],
        message: 'must be false in production',
      });
    }
    if (env.NODE_ENV === 'production' && !env.SESSION_COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_COOKIE_SECURE'],
        message: 'must be true in production',
      });
    }
    if (env.ANTHROPIC_ENABLED && env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_BASE_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_BASE_URL'],
        message: 'is required with ANTHROPIC_AUTH_TOKEN (the gateway address)',
      });
    }
    if (
      env.ANTHROPIC_ENABLED &&
      !env.ANTHROPIC_AUTH_TOKEN &&
      !/^sk-ant-[\w-]{8,}$/.test(env.ANTHROPIC_API_KEY ?? '')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'is required (sk-ant-...) when ANTHROPIC_ENABLED=true',
      });
    }
    if (env.SESSION_ABSOLUTE_TTL_MINUTES < env.SESSION_IDLE_TTL_MINUTES) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_ABSOLUTE_TTL_MINUTES'],
        message: 'must be greater than or equal to SESSION_IDLE_TTL_MINUTES',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Adapter for `ConfigModule.forRoot({ validate })`. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    // Report variable names and reasons only — never echo values, which may be secrets.
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}
