import { validateEnv } from './env.schema.js';

const base = { DATABASE_URL: 'postgresql://nova:secret@127.0.0.1:5432/nova' };

describe('validateEnv', () => {
  it('applies defaults when only DATABASE_URL is set', () => {
    expect(validateEnv(base)).toEqual({
      NODE_ENV: 'development',
      API_HOST: '127.0.0.1',
      API_PORT: 3100,
      DATABASE_URL: base.DATABASE_URL,
      DATABASE_CONNECT_TIMEOUT_MS: 3000,
      APP_ORIGIN: 'http://localhost:4200',
      SESSION_COOKIE_SECURE: false,
      SESSION_IDLE_TTL_MINUTES: 10_080,
      SESSION_ABSOLUTE_TTL_MINUTES: 43_200,
      SESSION_ROTATION_MINUTES: 15,
      AUTH_RATE_LIMIT_WINDOW_SECONDS: 900,
      AUTH_RATE_LIMIT_PER_IP: 30,
      AUTH_RATE_LIMIT_PER_ACCOUNT: 10,
      CHAT_RATE_LIMIT_PER_MINUTE: 20,
      CHAT_HISTORY_MAX_MESSAGES: 50,
      CHAT_REPLY_TIME_LIMIT_SECONDS: 180,
      OLLAMA_ENABLED: true,
      OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
      OLLAMA_NUM_CTX: 8192,
      OLLAMA_KEEP_ALIVE: '30m',
      ANTHROPIC_ENABLED: false,
      ANTHROPIC_MODELS: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
      ANTHROPIC_MAX_TOKENS: 64_000,
      ANTHROPIC_REFUSAL_FALLBACK: true,
      REMINDER_SCHEDULER_ENABLED: true,
      REMINDER_POLL_SECONDS: 30,
      ACTION_EXPIRY_SWEEP_ENABLED: true,
      ACTION_EXPIRY_SWEEP_SECONDS: 60,
      MCP_ALLOW_LOCAL_SERVERS: false,
      GOOGLE_REDIRECT_URI: 'http://localhost:3100/api/google/callback',
      SARVAM_API_KEY: '',
      SARVAM_BASE_URL: 'https://api.sarvam.ai',
      SARVAM_STT_MODEL: 'saaras:v3',
      SARVAM_STT_MODE: 'transcribe',
      SARVAM_TTS_MODEL: 'bulbul:v4-flash',
      SARVAM_TTS_SPEAKER: 'amelia_en_conversational',
      RECALL_ENABLED: true,
      RECALL_INTERVAL_SECONDS: 60,
      OLLAMA_EMBED_MODEL: 'nomic-embed-text',
      OLLAMA_SUMMARY_MODEL: '',
      CALENDAR_SYNC_ENABLED: true,
      CALENDAR_SYNC_MINUTES: 30,
      CALENDAR_ALLOW_PRIVATE_HOSTS: false,
    });
  });

  describe('AI providers', () => {
    const key = 'sk-ant-test-not-a-real-key';

    it('does not require an Anthropic key while Anthropic is disabled', () => {
      expect(validateEnv(base).ANTHROPIC_ENABLED).toBe(false);
    });

    it('requires a well-formed key when Anthropic is enabled', () => {
      expect(() => validateEnv({ ...base, ANTHROPIC_ENABLED: 'true' })).toThrow(
        /ANTHROPIC_API_KEY/,
      );
      expect(() =>
        validateEnv({ ...base, ANTHROPIC_ENABLED: 'true', ANTHROPIC_API_KEY: 'not-a-key' }),
      ).toThrow(/ANTHROPIC_API_KEY/);
      expect(
        validateEnv({ ...base, ANTHROPIC_ENABLED: 'true', ANTHROPIC_API_KEY: key })
          .ANTHROPIC_API_KEY,
      ).toBe(key);
    });

    it('accepts a gateway token (an LLM proxy) instead of a key, with the gateway address', () => {
      const gateway = {
        ...base,
        ANTHROPIC_ENABLED: 'true',
        ANTHROPIC_AUTH_TOKEN: 'local-proxy-token',
      };
      expect(() => validateEnv(gateway)).toThrow(/ANTHROPIC_BASE_URL/);
      expect(
        validateEnv({ ...gateway, ANTHROPIC_BASE_URL: 'http://127.0.0.1:4011' })
          .ANTHROPIC_AUTH_TOKEN,
      ).toBe('local-proxy-token');
    });

    it('never echoes the API key in validation errors', () => {
      const leaky = 'sk-ant-SECRET';
      expect(() =>
        validateEnv({ ...base, ANTHROPIC_ENABLED: 'true', ANTHROPIC_API_KEY: leaky }),
      ).toThrow(expect.objectContaining({ message: expect.not.stringContaining('SECRET') }));
    });

    it('parses the model allow-list', () => {
      expect(
        validateEnv({ ...base, ANTHROPIC_MODELS: ' claude-opus-5-5 , claude-haiku-5-5,' })
          .ANTHROPIC_MODELS,
      ).toEqual(['claude-opus-5-5', 'claude-haiku-5-5']);
      expect(() => validateEnv({ ...base, ANTHROPIC_MODELS: 'bad model' })).toThrow(
        /ANTHROPIC_MODELS/,
      );
    });

    it.each(['http://127.0.0.1:11434', 'http://localhost:11434', 'http://[::1]:11434'])(
      'accepts a loopback Ollama URL %s',
      (url) => {
        expect(validateEnv({ ...base, OLLAMA_BASE_URL: url }).OLLAMA_BASE_URL).toBe(url);
      },
    );

    it.each(['http://192.168.1.20:11434', 'http://ollama.example.com', 'https://127.0.0.1:11434'])(
      'rejects a non-local Ollama URL %s (local-only would no longer be local)',
      (url) => {
        expect(() => validateEnv({ ...base, OLLAMA_BASE_URL: url })).toThrow(/OLLAMA_BASE_URL/);
      },
    );
  });

  it('coerces numeric and boolean strings from the environment', () => {
    const env = validateEnv({
      ...base,
      API_PORT: '8080',
      DATABASE_CONNECT_TIMEOUT_MS: '500',
      SESSION_COOKIE_SECURE: 'true',
    });
    expect(env.API_PORT).toBe(8080);
    expect(env.DATABASE_CONNECT_TIMEOUT_MS).toBe(500);
    expect(env.SESSION_COOKIE_SECURE).toBe(true);
  });

  it('does not require cloud AI credentials', () => {
    expect(() => validateEnv(base)).not.toThrow();
  });

  it('fails when DATABASE_URL is missing', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
  });

  it.each(['mysql://u:p@localhost/db', 'not a url', ''])(
    'rejects non-PostgreSQL DATABASE_URL %j',
    (url) => {
      expect(() => validateEnv({ DATABASE_URL: url })).toThrow(/DATABASE_URL/);
    },
  );

  it.each(['0', '70000', 'abc', '3.5'])('rejects invalid API_PORT %j', (port) => {
    expect(() => validateEnv({ ...base, API_PORT: port })).toThrow(/API_PORT/);
  });

  it('rejects unknown NODE_ENV values', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  // A valid 32-byte key, as production requires one for stored secrets.
  const production = {
    ...base,
    NODE_ENV: 'production',
    NOVA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  };

  it('defaults to Secure cookies in production and refuses to disable them', () => {
    expect(validateEnv(production).SESSION_COOKIE_SECURE).toBe(true);
    expect(() => validateEnv({ ...production, SESSION_COOKIE_SECURE: 'false' })).toThrow(
      /SESSION_COOKIE_SECURE/,
    );
  });

  it('requires a 32-byte encryption key in production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/NOVA_ENCRYPTION_KEY/);
    expect(() => validateEnv({ ...base, NOVA_ENCRYPTION_KEY: 'too-short' })).toThrow(
      /NOVA_ENCRYPTION_KEY/,
    );
  });

  it('never allows private calendar hosts in production', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'production', CALENDAR_ALLOW_PRIVATE_HOSTS: 'true' }),
    ).toThrow(/CALENDAR_ALLOW_PRIVATE_HOSTS/);
  });

  it('rejects an absolute session lifetime shorter than the idle timeout', () => {
    expect(() =>
      validateEnv({ ...base, SESSION_IDLE_TTL_MINUTES: '60', SESSION_ABSOLUTE_TTL_MINUTES: '30' }),
    ).toThrow(/SESSION_ABSOLUTE_TTL_MINUTES/);
  });

  it('rejects a non-http APP_ORIGIN', () => {
    expect(() => validateEnv({ ...base, APP_ORIGIN: 'ftp://example.com' })).toThrow(/APP_ORIGIN/);
  });

  it('never includes secret values in the error message', () => {
    const secret = 'super-secret-password';
    expect(() => validateEnv({ DATABASE_URL: `mysql://u:${secret}@h/db` })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret) }),
    );
  });
});
