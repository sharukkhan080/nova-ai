import { defineConfig } from '@playwright/test';
import { loadRootEnv, resolveTestDatabaseUrl } from '../apps/api/test/support/test-database.js';
import { FAKE_ANTHROPIC_URL, FAKE_OLLAMA_URL } from './helpers.js';

// Browser end-to-end tests: the real Angular app and NestJS API, started on
// their own ports and pointed at the dedicated test database. An unsafe or
// missing TEST_DATABASE_URL aborts before anything starts.
loadRootEnv();
const testDatabaseUrl = resolveTestDatabaseUrl(process.env);

const API_PORT = '3101';
const WEB_PORT = '4201';
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`;

const serverEnv = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl,
  TEST_DATABASE_URL: testDatabaseUrl,
  API_HOST: '127.0.0.1',
  API_PORT,
  APP_ORIGIN: WEB_ORIGIN,
  SESSION_COOKIE_SECURE: 'false',
  AUTH_RATE_LIMIT_PER_IP: '1000',
  AUTH_RATE_LIMIT_PER_ACCOUNT: '1000',
  CHAT_RATE_LIMIT_PER_MINUTE: '1000',
  // Deliver reminders quickly so the browser test can observe them.
  REMINDER_SCHEDULER_ENABLED: 'true',
  REMINDER_POLL_SECONDS: '2',
  OLLAMA_BASE_URL: FAKE_OLLAMA_URL,
  // The test calendar is served by the fake Ollama server on loopback.
  CALENDAR_ALLOW_PRIVATE_HOSTS: 'true',
  CALENDAR_SYNC_ENABLED: 'false',
  // The fake Ollama has no embedding endpoint; recall is tested in the API suite.
  RECALL_ENABLED: 'false',
  ANTHROPIC_ENABLED: 'true',
  // Not a credential: only accepted by the fake Anthropic server below.
  ANTHROPIC_API_KEY: 'sk-ant-e2e-fake-key-not-real',
  // Never reach the real Sarvam AI from tests.
  SARVAM_API_KEY: '',
  ANTHROPIC_BASE_URL: FAKE_ANTHROPIC_URL,
} as Record<string, string>;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  use: {
    baseURL: WEB_ORIGIN,
    // Uses the locally installed Microsoft Edge; no browser download required.
    channel: 'msedge',
    headless: true,
    trace: 'retain-on-failure',
    // Deterministic dates: new accounts adopt the browser's timezone, so pin it.
    timezoneId: 'UTC',
  },
  webServer: [
    {
      command: 'node apps/api/test/fakes/fake-llm-servers.ts 11435 11436',
      cwd: '..',
      url: `${FAKE_OLLAMA_URL}/api/version`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      // Own output folder (dist-e2e): a running dev API keeps its dist/.
      command: 'pnpm --filter @nova/api exec nest start --path tsconfig.e2e.json',
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      env: serverEnv,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: `pnpm --filter @nova/web exec ng serve --port ${WEB_PORT}`,
      url: WEB_ORIGIN,
      env: serverEnv,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
