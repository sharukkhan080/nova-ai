import { defineConfig } from 'vitest/config';
import { loadRootEnv, resolveTestDatabaseUrl } from './test/support/test-database.js';

// Integration tests boot the real Nest app against the dedicated test database
// (`pnpm db:test:up`). The URL is validated here, so a missing or unsafe
// TEST_DATABASE_URL aborts the run before any test or migration executes.
loadRootEnv();
const testDatabaseUrl = resolveTestDatabaseUrl(process.env);

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.int-spec.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // Test files share one database and truncate it between tests.
    fileParallelism: false,
    globalSetup: ['./test/support/global-setup.ts'],
    setupFiles: ['./test/support/per-file-setup.ts'],
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl,
      TEST_DATABASE_URL: testDatabaseUrl,
      APP_ORIGIN: 'http://localhost:4200',
      SESSION_COOKIE_SECURE: 'false',
      // Generous by default; rate-limit tests lower these for their own app instance.
      AUTH_RATE_LIMIT_PER_IP: '1000',
      AUTH_RATE_LIMIT_PER_ACCOUNT: '1000',
      // Tests drive the reminder scheduler explicitly (runOnce with a fixed clock).
      REMINDER_SCHEDULER_ENABLED: 'false',
      ACTION_EXPIRY_SWEEP_ENABLED: 'false',
      RECALL_ENABLED: 'false',
      // MCP tests run a real MCP server on loopback; a fixed key encrypts its token.
      MCP_ALLOW_LOCAL_SERVERS: 'true',
      NOVA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
      // Calendars are synced explicitly; the local ICS test server is on loopback.
      CALENDAR_SYNC_ENABLED: 'false',
      CALENDAR_ALLOW_PRIVATE_HOSTS: 'true',
      // Never reach the real Sarvam AI from tests (voice tests use a local stand-in).
      SARVAM_API_KEY: '',
    },
  },
});
