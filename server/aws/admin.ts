import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { parse } from 'pg-connection-string';
import { copyHosted, migrateHosted, tableCounts } from './hosted-schema.js';

type AdminEvent = { action?: 'migrate' | 'status' | 'copy'; confirm?: string };
export const COPY_CONFIRMATION = 'copy the previous database into the empty AWS database';

const secrets = new SecretsManagerClient({});
async function secret(id: string | undefined) {
  if (!id) throw new Error('A required secret is not configured for this function.');
  const result = await secrets.send(new GetSecretValueCommand({ SecretId: id }));
  return JSON.parse(result.SecretString || '{}') as Record<string, string>;
}

async function connect(config: pg.ClientConfig) {
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 10000 });
  // A dropped connection must reject the running query, not crash the function.
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

// The administrator's password is managed and rotated by RDS. It is read at
// call time, and only this function's role is allowed to read it.
async function admin() {
  const { username, password } = await secret(process.env.DATABASE_ADMIN_SECRET_ARN);
  return connect({
    host: process.env.DATABASE_HOST,
    port: Number(process.env.DATABASE_PORT || 5432),
    database: process.env.DATABASE_NAME,
    user: username,
    password,
    ssl: { ca: await readFile(new URL('./certs/aws-rds-global-bundle.pem', import.meta.url)) },
  });
}

// The owner stores the previous database's connection URL in a secret for the
// cutover and clears it afterwards. Its certificate is checked against the
// previous provider's published root.
async function previous() {
  const { url } = await secret(process.env.SOURCE_DATABASE_SECRET_ARN);
  if (!url?.trim())
    throw new Error('Store the previous database URL in the cutover secret before copying.');
  const { host, port, database, user, password } = parse(url.trim());
  return connect({
    host: host || undefined,
    port: Number(port || 5432),
    database: database || undefined,
    user,
    password,
    ssl: { ca: await readFile(new URL('./cutover/supabase-root-2021.crt', import.meta.url)) },
  });
}

// Invoked directly by the owner or the deploy script, never by a web request.
export async function handler(event: AdminEvent = {}) {
  const target = await admin();
  try {
    if (event.action === 'migrate') {
      await migrateHosted(target, new URL('./migrations/', import.meta.url));
      return { ok: true, action: 'migrate' };
    }
    if (event.action === 'status')
      return { ok: true, action: 'status', rows: await tableCounts(target) };
    if (event.action === 'copy') {
      if (event.confirm !== COPY_CONFIRMATION)
        throw new Error(`Copying requires confirm: "${COPY_CONFIRMATION}".`);
      const source = await previous();
      try {
        return { ok: true, action: 'copy', rows: await copyHosted(source, target) };
      } finally {
        await source.end().catch(() => undefined);
      }
    }
    throw new Error('Unknown action. Use migrate, status or copy.');
  } finally {
    await target.end().catch(() => undefined);
  }
}
