import {
  assertConnectedToTestDatabase,
  resetTestDatabase,
  resolveTestDatabaseUrl,
} from './test-database.js';

const TEST = 'postgresql://nova:pw@127.0.0.1:5434/nova_test';
const DEV = 'postgresql://nova:pw@127.0.0.1:5432/nova';

describe('resolveTestDatabaseUrl', () => {
  it('returns a correctly named, separate test database URL', () => {
    expect(resolveTestDatabaseUrl({ TEST_DATABASE_URL: TEST, DATABASE_URL: DEV })).toBe(TEST);
  });

  it('never falls back to DATABASE_URL', () => {
    expect(() => resolveTestDatabaseUrl({ DATABASE_URL: DEV })).toThrow(
      /TEST_DATABASE_URL is not set/,
    );
  });

  it('refuses database names without the _test suffix', () => {
    expect(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: DEV })).toThrow(/must end in "_test"/);
  });

  it('refuses when DATABASE_URL targets the same database (host alias, default port)', () => {
    expect(() =>
      resolveTestDatabaseUrl({
        TEST_DATABASE_URL: 'postgresql://a:b@localhost/nova_test',
        DATABASE_URL: 'postgresql://c:d@127.0.0.1:5432/nova_test',
      }),
    ).toThrow(/points at the DATABASE_URL database/);
  });

  it('refuses an unparseable URL', () => {
    expect(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: 'nonsense_test' })).toThrow(
      /not a valid URL/,
    );
  });
});

describe('resetTestDatabase', () => {
  const client = (db: string) => ({
    $queryRawUnsafe: vi.fn().mockResolvedValue([{ db }]),
    $executeRawUnsafe: vi.fn().mockResolvedValue(0),
  });

  it('truncates only after the server confirms a *_test database', async () => {
    const c = client('nova_test');
    await resetTestDatabase(c);
    expect(c.$executeRawUnsafe).toHaveBeenCalledWith(expect.stringContaining('TRUNCATE'));
  });

  it('refuses to touch a non-test database, whatever the URL claimed', async () => {
    const c = client('nova');
    await expect(resetTestDatabase(c)).rejects.toThrow(/Refusing to modify database "nova"/);
    await expect(assertConnectedToTestDatabase(c)).rejects.toThrow();
    expect(c.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});
