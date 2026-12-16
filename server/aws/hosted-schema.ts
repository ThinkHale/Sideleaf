import { readFile } from 'node:fs/promises';

export type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

const files = ['hosted_010_schema.sql', '001_notebook.sql', 'hosted_020_access.sql'];

// The hosted schema is the local table definitions placed in a private schema
// and wrapped in role, grant and row-security statements. Every statement is
// repeatable, so one transaction brings any database up to date.
export async function migrateHosted(
  admin: Queryable,
  directory = new URL('../migrations/', import.meta.url),
) {
  const statements = await Promise.all(
    files.map((file) => readFile(new URL(file, directory), 'utf8')),
  );
  await admin.query('BEGIN');
  try {
    for (const statement of statements) await admin.query(statement);
    await admin.query('COMMIT');
  } catch (error) {
    await admin.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

// Parents before children, so foreign keys hold while rows arrive. Rate-limit
// counters and watchdog freshness describe the old deployment and stay behind.
export const copiedTables = [
  { name: 'auth_user', key: 'id' },
  { name: 'auth_session', key: 'id' },
  { name: 'auth_account', key: 'id' },
  { name: 'auth_verification', key: 'id' },
  { name: 'notebooks', key: 'id' },
  { name: 'pages', key: 'id' },
  { name: 'page_revisions', key: 'page_id, version' },
  { name: 'legal_acceptances', key: 'user_id, terms_version' },
  { name: 'billing_customers', key: 'user_id, livemode' },
  { name: 'billing_subscriptions', key: 'id' },
  { name: 'billing_events', key: 'id' },
  { name: 'capture_sessions', key: 'id' },
  { name: 'capture_usage', key: 'user_id, period_start' },
  { name: 'meeting_transcripts', key: 'id' },
] as const;

export async function tableCounts(database: Queryable) {
  const counts: Record<string, number> = {};
  for (const { name } of copiedTables) {
    const result = await database.query(`SELECT count(*)::int AS rows FROM sideleaf.${name}`);
    counts[name] = Number(result.rows[0].rows);
  }
  return counts;
}

// Copies every account, page and record from the previous database. Rows cross
// as PostgreSQL's own JSON text, so timestamps keep their microseconds and
// documents are never reinterpreted by JavaScript. The source is read in one
// snapshot and the target is written in one transaction: either every table
// arrives with matching counts or nothing changes.
export async function copyHosted(source: Queryable, target: Queryable, batch = 200) {
  const existing = await tableCounts(target);
  const occupied = Object.entries(existing).filter(([, rows]) => rows > 0);
  if (occupied.length)
    throw new Error(
      `The target already holds data in ${occupied.map(([name]) => name).join(', ')}. Nothing was copied.`,
    );
  await source.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await target.query('BEGIN');
  try {
    const expected = await tableCounts(source);
    for (const { name, key } of copiedTables) {
      for (let offset = 0; offset < expected[name]; offset += batch) {
        const page = await source.query(
          `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)::text AS rows
             FROM (SELECT * FROM sideleaf.${name} ORDER BY ${key} LIMIT $1 OFFSET $2) t`,
          [batch, offset],
        );
        await target.query(
          `INSERT INTO sideleaf.${name}
             SELECT * FROM jsonb_populate_recordset(NULL::sideleaf.${name}, $1::jsonb)`,
          [page.rows[0].rows],
        );
      }
    }
    const copied = await tableCounts(target);
    const short = copiedTables.filter(({ name }) => copied[name] !== expected[name]);
    if (short.length)
      throw new Error(
        `Row counts differ for ${short.map(({ name }) => name).join(', ')}. Nothing was copied.`,
      );
    await target.query('COMMIT');
    return copied;
  } catch (error) {
    await target.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await source.query('ROLLBACK').catch(() => undefined);
  }
}
