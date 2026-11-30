import {
  loadRootEnv,
  prepareTestDatabase,
  resolveTestDatabaseUrl,
} from '../apps/api/test/support/test-database.js';

/** Migrates and empties the test database before the browser tests run. */
export default function globalSetup(): void {
  loadRootEnv();
  prepareTestDatabase(resolveTestDatabaseUrl(process.env));
}
