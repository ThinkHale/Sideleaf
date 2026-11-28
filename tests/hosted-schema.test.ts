import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { copiedTables, copyHosted, migrateHosted, tableCounts } from '../server/aws/hosted-schema';

// node-postgres runs a parameterless string as a multi-statement script.
function client(database: PGlite) {
  return {
    async query(text: string, values?: unknown[]) {
      if (!values) {
        const results = await database.exec(text);
        return { rows: (results.at(-1)?.rows ?? []) as Record<string, unknown>[] };
      }
      return { rows: (await database.query(text, values)).rows as Record<string, unknown>[] };
    },
  };
}

let databases: PGlite[] = [];
async function hosted() {
  const database = new PGlite();
  databases.push(database);
  await migrateHosted(client(database));
  return database;
}
beforeEach(() => (databases = []));
afterEach(() => Promise.all(databases.map((database) => database.close())));

const seed = `
  INSERT INTO sideleaf.auth_user VALUES ('u1','Synthetic','synthetic@example.invalid',false,NULL,'2026-09-07 13:00:25.123456','2026-09-07 13:00:25.123456');
  INSERT INTO sideleaf.auth_session VALUES ('s1','2026-12-01 00:00:00','token-1','2026-09-07 13:00:26','2026-09-07 13:00:26',NULL,NULL,'u1');
  INSERT INTO sideleaf.notebooks (id,user_id,name) VALUES ('n1','u1','Notes');
  INSERT INTO sideleaf.pages (id,user_id,notebook_id,title,document,version)
    VALUES ('p1','u1','n1','Plan','{"blocks":[{"id":"b1","text":"café \\"quoted\\" 9007199254740993"}],"n":9007199254740993}',2);
  INSERT INTO sideleaf.page_revisions (page_id,version,title,document,mutation_id)
    VALUES ('p1',1,'Plan','{"blocks":[]}','m1'),('p1',2,'Plan','{"blocks":[1]}','m2');
  INSERT INTO sideleaf.legal_acceptances VALUES ('u1','2026-09-09.1','2026-09-09 17:31:09.654321+00','2026-09-09 17:31:09.654321+00','${'a'.repeat(64)}');
  INSERT INTO sideleaf.capture_usage VALUES ('u1','2026-09-01 00:00:00+00','2026-10-01 00:00:00+00',9007199254740993);
  INSERT INTO sideleaf.auth_rate_limit VALUES ('r1','key',3,1);
`;

describe('hosted schema', () => {
  it('creates the private schema with every table and can be applied again', async () => {
    const database = await hosted();
    await migrateHosted(client(database));
    const tables = await database.query<{ tablename: string; rowsecurity: boolean }>(
      "SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'sideleaf'",
    );
    expect(tables.rows).toHaveLength(16);
    expect(tables.rows.every((table) => table.rowsecurity)).toBe(true);
    const stray = await database.query(
      "SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'auth_user'",
    );
    expect(stray.rows).toHaveLength(0);
  });

  it('lets the backend role work with rows but not change the schema', async () => {
    const database = await hosted();
    await database.exec(seed);
    // A real sign-in applies the role's search path; SET ROLE does not.
    await database.exec('SET ROLE sideleaf_runtime; SET search_path = sideleaf');
    const pages = await database.query('SELECT id FROM pages');
    expect(pages.rows).toEqual([{ id: 'p1' }]);
    await database.exec("UPDATE pages SET title = 'Edited' WHERE id = 'p1'");
    await expect(database.exec('CREATE TABLE sideleaf.extra (id text)')).rejects.toThrow(
      /permission denied/,
    );
    await expect(database.exec('DROP TABLE sideleaf.pages')).rejects.toThrow(/must be owner/);
  });

  it('keeps legal acceptance evidence append-only for the backend role', async () => {
    const database = await hosted();
    await database.exec(seed);
    // A real sign-in applies the role's search path; SET ROLE does not.
    await database.exec('SET ROLE sideleaf_runtime; SET search_path = sideleaf');
    await database.exec(
      `INSERT INTO legal_acceptances VALUES ('u1','next',now(),now(),'${'b'.repeat(64)}')`,
    );
    await expect(
      database.exec("UPDATE legal_acceptances SET terms_version = 'changed'"),
    ).rejects.toThrow(/permission denied/);
    await expect(database.exec('DELETE FROM legal_acceptances')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      database.exec("INSERT INTO legal_acceptances VALUES ('u1','bad',now(),now(),'not-a-hash')"),
    ).rejects.toThrow(/legal_acceptances_bundle_sha256/);
  });
});

describe('copying the previous database', () => {
  it('copies every record exactly, in one step', async () => {
    const [source, target] = [await hosted(), await hosted()];
    await source.exec(seed);
    const copied = await copyHosted(client(source), client(target), 1);
    expect(copied).toEqual(await tableCounts(client(source)));
    expect(copied).toMatchObject({ auth_user: 1, pages: 1, page_revisions: 2, capture_usage: 1 });
    for (const { name, key } of copiedTables) {
      const read = `SELECT to_jsonb(t)::text AS row FROM sideleaf.${name} t ORDER BY ${key}`;
      expect((await target.query(read)).rows, name).toEqual((await source.query(read)).rows);
    }
    const page = await target.query<{ created: string; text: string; used: string }>(`
      SELECT (SELECT created_at::text FROM sideleaf.auth_user) AS created,
             (SELECT document::text FROM sideleaf.pages) AS text,
             (SELECT used_ms::text FROM sideleaf.capture_usage) AS used`);
    expect(page.rows[0].created).toBe('2026-09-07 13:00:25.123456');
    expect(page.rows[0].text).toContain('9007199254740993');
    expect(page.rows[0].text).toContain('café \\"quoted\\"');
    expect(page.rows[0].used).toBe('9007199254740993');
  });

  it('leaves rate-limit counters behind', async () => {
    const [source, target] = [await hosted(), await hosted()];
    await source.exec(seed);
    await copyHosted(client(source), client(target));
    expect((await target.query('SELECT 1 FROM sideleaf.auth_rate_limit')).rows).toHaveLength(0);
  });

  it('refuses to copy into a database that already holds accounts', async () => {
    const [source, target] = [await hosted(), await hosted()];
    await source.exec(seed);
    await target.exec(seed);
    await expect(copyHosted(client(source), client(target))).rejects.toThrow(
      'already holds data in auth_user',
    );
  });

  it('copies nothing when any table fails', async () => {
    const [source, target] = [await hosted(), await hosted()];
    await source.exec(seed);
    await target.exec('ALTER TABLE sideleaf.pages ADD CONSTRAINT synthetic CHECK (version < 2)');
    await expect(copyHosted(client(source), client(target))).rejects.toThrow(/synthetic/);
    expect(Object.values(await tableCounts(client(target))).every((rows) => rows === 0)).toBe(true);
  });
});
