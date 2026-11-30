import { resolveTestDatabaseUrl } from './test-database.js';

// Runs in every test worker before the test file is loaded: the app under test
// must be pointed at the validated test database and nothing else.
const testDatabaseUrl = resolveTestDatabaseUrl(process.env);
if (process.env['DATABASE_URL'] !== testDatabaseUrl) {
  throw new Error('Refusing to run: DATABASE_URL in the test worker is not the test database.');
}
