/**
 * Test-database safety rails. Integration and E2E tests may only ever touch a
 * database that is (a) configured explicitly via TEST_DATABASE_URL, (b) named
 * `*_test`, and (c) not the development database. These checks run before
 * migrations, before every test file, and again inside the cleanup helper by
 * asking PostgreSQL which database the connection is actually using.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const TEST_DATABASE_SUFFIX = '_test';

const API_ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Runs the Prisma CLI against the given database (no shell involved). The
 * caller passes an already-validated test URL; DATABASE_URL is overridden so
 * prisma.config.ts cannot pick up the development database from `.env`.
 */
export function runPrismaAgainst(databaseUrl: string, args: string[]): void {
  const cli = createRequire(`${API_ROOT}package.json`).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [cli, ...args], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });
}

/** Applies committed migrations, then empties all tables (guarded server-side). */
export function prepareTestDatabase(databaseUrl: string): void {
  runPrismaAgainst(databaseUrl, ['migrate', 'deploy']);
  runPrismaAgainst(databaseUrl, ['db', 'execute', '--file', 'test/support/reset-test-db.sql']);
}

/** Loads the repository-root `.env` without overriding variables already set. */
export function loadRootEnv(): void {
  const rootEnvFile = fileURLToPath(new URL('../../../../.env', import.meta.url));
  if (existsSync(rootEnvFile)) {
    process.loadEnvFile(rootEnvFile);
  }
}

interface DatabaseTarget {
  host: string;
  port: string;
  database: string;
}

function parseTarget(url: string): DatabaseTarget {
  const parsed = new URL(url);
  return {
    host: parsed.hostname.toLowerCase().replace(/^localhost$/, '127.0.0.1'),
    port: parsed.port || '5432',
    database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
  };
}

/**
 * Returns TEST_DATABASE_URL after verifying it is safe to wipe. Throws (and so
 * aborts the whole test run) on any doubt.
 */
export function resolveTestDatabaseUrl(env: Record<string, string | undefined>): string {
  const testUrl = env['TEST_DATABASE_URL'];
  if (!testUrl) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Integration tests never fall back to DATABASE_URL; ' +
        'see README "Tests" for the dedicated test database.',
    );
  }

  let target: DatabaseTarget;
  try {
    target = parseTarget(testUrl);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid URL.');
  }
  if (!target.database.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error(
      `Refusing to run tests: the test database name must end in "${TEST_DATABASE_SUFFIX}".`,
    );
  }

  const devUrl = env['DATABASE_URL'];
  if (devUrl && devUrl !== testUrl) {
    try {
      const dev = parseTarget(devUrl);
      if (
        dev.host === target.host &&
        dev.port === target.port &&
        dev.database === target.database
      ) {
        throw new Error(
          'Refusing to run tests: TEST_DATABASE_URL points at the DATABASE_URL database.',
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Refusing')) throw error;
      // An unparseable DATABASE_URL cannot be the same database; config validation reports it.
    }
  }
  return testUrl;
}

interface RawQueryClient {
  $queryRawUnsafe<T = unknown>(query: string): Promise<T>;
  $executeRawUnsafe(query: string): Promise<number>;
}

/** Asks the server which database this connection is using and refuses anything but a test DB. */
export async function assertConnectedToTestDatabase(client: RawQueryClient): Promise<void> {
  const rows = await client.$queryRawUnsafe<{ db: string }[]>('SELECT current_database() AS db');
  const db = rows[0]?.db ?? '';
  if (!db.endsWith(TEST_DATABASE_SUFFIX)) {
    throw new Error(`Refusing to modify database "${db}": not a test database.`);
  }
}

/** Removes all application data. Only runs after confirming the live connection is a test DB. */
export async function resetTestDatabase(client: RawQueryClient): Promise<void> {
  await assertConnectedToTestDatabase(client);
  await client.$executeRawUnsafe(
    'TRUNCATE TABLE "mcp_servers", "recall_items", "calendar_events", "calendar_sources", "action_events", "actions", "notifications", "reminders", "tasks", "goals", "memory_usages", "memories", "messages", "conversations", "sessions", "users" RESTART IDENTITY CASCADE',
  );
}
