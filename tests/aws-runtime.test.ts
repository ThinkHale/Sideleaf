import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { databasePassword, loadOrigin, loadSecrets, secretIds } from '../server/aws/runtime';

const names = [
  'BETTER_AUTH_SECRET',
  'OPENAI_API_KEY',
  'STRIPE_SECRET_KEY',
  'DATABASE_URL',
  'NODE_ENV',
  'APP_ORIGIN',
  'DATABASE_IAM_AUTH',
];
beforeEach(() => {
  for (const name of names) vi.stubEnv(name, undefined);
});
afterEach(() => vi.unstubAllEnvs());

function secrets(values: Record<string, unknown>) {
  return {
    secrets: {
      send: vi.fn(async (command: { input: { SecretId: string } }) => ({
        SecretString: JSON.stringify(values[command.input.SecretId]),
      })),
    },
  };
}

describe('hosted secrets', () => {
  it('reads a comma-separated list of secret identifiers', () => {
    expect(secretIds(' arn:one , arn:two,, ')).toEqual(['arn:one', 'arn:two']);
    expect(secretIds('')).toEqual([]);
  });

  it('merges recognised names from every secret', async () => {
    const clients = secrets({
      one: { BETTER_AUTH_SECRET: 'synthetic-auth' },
      two: { OPENAI_API_KEY: ' synthetic-openai\n' },
    });
    await loadSecrets(['one', 'two'], clients as never);
    expect(process.env.BETTER_AUTH_SECRET).toBe('synthetic-auth');
    expect(process.env.OPENAI_API_KEY).toBe('synthetic-openai');
  });

  it('cannot redirect the database or change the runtime mode', async () => {
    await loadSecrets(
      ['one'],
      secrets({
        one: { DATABASE_URL: 'postgresql://elsewhere.invalid/db', NODE_ENV: 'development' },
      }) as never,
    );
    expect(process.env.DATABASE_URL).toBeUndefined();
    expect(process.env.NODE_ENV).toBeUndefined();
  });

  it('treats an empty value as a credential that has not been entered', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic-existing');
    await loadSecrets(
      ['one'],
      secrets({ one: { STRIPE_SECRET_KEY: '', OPENAI_API_KEY: 7 } }) as never,
    );
    expect(process.env.STRIPE_SECRET_KEY).toBe('synthetic-existing');
    expect(process.env.OPENAI_API_KEY).toBeUndefined();
  });

  it('rejects a secret that is not a JSON object', async () => {
    await expect(loadSecrets(['one'], secrets({ one: ['list'] }) as never)).rejects.toThrow(
      'not a JSON object',
    );
  });
});

describe('hosted public origin', () => {
  const parameter = (Value: string) => ({
    parameters: { send: vi.fn(async () => ({ Parameter: { Value } })) },
  });

  it('reads the published origin and trims a trailing slash', async () => {
    await loadOrigin('/sideleaf/app-origin', parameter('https://d111.cloudfront.net/') as never);
    expect(process.env.APP_ORIGIN).toBe('https://d111.cloudfront.net');
  });

  it('keeps an origin that is already set', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://notes.example.com');
    const clients = parameter('https://d111.cloudfront.net');
    await loadOrigin('/sideleaf/app-origin', clients as never);
    expect(process.env.APP_ORIGIN).toBe('https://notes.example.com');
    expect(clients.parameters.send).not.toHaveBeenCalled();
  });

  it('rejects an origin that is not HTTPS', async () => {
    await expect(
      loadOrigin('/sideleaf/app-origin', parameter('http://d111.cloudfront.net') as never),
    ).rejects.toThrow('not HTTPS');
  });
});

describe('IAM database authentication', () => {
  const url =
    'postgresql://sideleaf_runtime@db.synthetic.us-east-1.rds.amazonaws.com:5432/sideleaf?sslmode=verify-full';

  it('is off unless explicitly enabled', () => {
    expect(databasePassword(url)).toBeUndefined();
  });

  it('signs a short-lived token for the runtime role and host', async () => {
    vi.stubEnv('DATABASE_IAM_AUTH', 'true');
    vi.stubEnv('AWS_REGION', 'us-east-1');
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'AKIASYNTHETICEXAMPLE');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'synthetic-secret-access-key');
    const token = await databasePassword(url)!();
    expect(token).toContain('db.synthetic.us-east-1.rds.amazonaws.com:5432/');
    expect(token).toContain('Action=connect');
    expect(token).toContain('DBUser=sideleaf_runtime');
    expect(token).toContain('X-Amz-Expires=900');
    expect(token).toContain('X-Amz-Signature=');
  });

  it('needs a host and a user to sign for', () => {
    vi.stubEnv('DATABASE_IAM_AUTH', 'true');
    expect(() => databasePassword('postgresql:///sideleaf')).toThrow('host and a user');
  });
});
