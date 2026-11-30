import { loadRootEnv, prepareTestDatabase, resolveTestDatabaseUrl } from './test-database.js';

/** Migrates and empties the test database once per integration run. */
export default function setup(): void {
  loadRootEnv();
  prepareTestDatabase(resolveTestDatabaseUrl(process.env));
}
