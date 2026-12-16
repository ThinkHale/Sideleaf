import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { Signer } from '@aws-sdk/rds-signer';
import { parse } from 'pg-connection-string';

// Only these names may enter the process environment from Secrets Manager. A
// secret cannot redirect the database, switch off TLS or change NODE_ENV.
const secretNames = new Set([
  'BETTER_AUTH_SECRET',
  'CAPTURE_CRON_SECRET',
  'OPENAI_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'SIDELEAF_ORIGIN_SECRET',
]);

type Send = (command: never) => Promise<unknown>;
type Clients = { secrets?: { send: Send }; parameters?: { send: Send } };

export function secretIds(value = process.env.SIDELEAF_SECRET_IDS) {
  return (value || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

// Each secret is a JSON object of environment names to values. Empty values are
// placeholders for credentials the owner has not entered yet.
export async function loadSecrets(ids = secretIds(), clients: Clients = {}) {
  if (!ids.length) return;
  const client = clients.secrets ?? new SecretsManagerClient({});
  const results = await Promise.all(
    ids.map(
      (SecretId) =>
        client.send(new GetSecretValueCommand({ SecretId }) as never) as Promise<{
          SecretString?: string;
        }>,
    ),
  );
  for (const result of results) {
    const values: unknown = JSON.parse(result.SecretString || '{}');
    if (!values || typeof values !== 'object' || Array.isArray(values))
      throw new Error('A Sideleaf secret is not a JSON object.');
    for (const [name, value] of Object.entries(values)) {
      if (secretNames.has(name) && typeof value === 'string' && value.trim())
        process.env[name] = value.trim();
    }
  }
}

// CloudFront's address is only known after the distribution exists, so the
// stack publishes the public origin as a parameter rather than a function setting.
export async function loadOrigin(
  name = process.env.SIDELEAF_ORIGIN_PARAMETER,
  clients: Clients = {},
) {
  if (process.env.APP_ORIGIN || !name) return;
  const client = clients.parameters ?? new SSMClient({});
  const result = (await client.send(new GetParameterCommand({ Name: name }) as never)) as {
    Parameter?: { Value?: string };
  };
  const origin = result.Parameter?.Value?.trim();
  if (!origin?.startsWith('https://')) throw new Error('The public origin parameter is not HTTPS.');
  process.env.APP_ORIGIN = origin.replace(/\/+$/, '');
}

// An RDS IAM token is signed locally from the function's role, lasts 15
// minutes and is only presented when a connection opens. The runtime database
// role has no password to leak.
export function databasePassword(connection = process.env.DATABASE_URL) {
  if (process.env.DATABASE_IAM_AUTH !== 'true' || !connection) return undefined;
  const { host, port, user } = parse(connection);
  if (!host || !user) throw new Error('IAM database authentication needs a host and a user.');
  const signer = new Signer({ hostname: host, port: Number(port || 5432), username: user });
  return () => signer.getAuthToken();
}
