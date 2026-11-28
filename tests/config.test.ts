import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configuration, passwordAuthEnabled } from '../server/config';

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('DATABASE_URL', 'postgresql://synthetic.invalid/sideleaf');
  vi.stubEnv('BETTER_AUTH_SECRET', 'synthetic-test-secret-0000000000000000000000000');
  for (const name of ['APP_ORIGIN', 'ENABLE_PASSWORD_AUTH']) vi.stubEnv(name, undefined);
});

afterEach(() => vi.unstubAllEnvs());

describe('production password authentication opt-in', () => {
  it.each([undefined, '', 'false', 'TRUE', '1'])('stays disabled for %s', (value) => {
    vi.stubEnv('ENABLE_PASSWORD_AUTH', value);
    expect(passwordAuthEnabled({ production: true })).toBe(false);
  });

  it('enables the production beta only with the explicit true value', () => {
    vi.stubEnv('ENABLE_PASSWORD_AUTH', 'true');
    expect(passwordAuthEnabled({ production: true })).toBe(true);
  });

  it('preserves local development sign-in without a cloud opt-in', () => {
    expect(passwordAuthEnabled({ production: false })).toBe(true);
  });
});

describe('deployment origin selection', () => {
  it('uses the configured public origin', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://notes.example.com');
    expect((await configuration()).origin).toBe('https://notes.example.com');
  });

  it('refuses to start production without a public origin', async () => {
    await expect(configuration()).rejects.toThrow('HTTPS APP_ORIGIN');
  });

  it('refuses a production origin that is not HTTPS', async () => {
    vi.stubEnv('APP_ORIGIN', 'http://notes.example.com');
    await expect(configuration()).rejects.toThrow('HTTPS APP_ORIGIN');
  });

  it('keeps the existing local development address', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const config = await configuration();
    expect(config.production).toBe(false);
    expect(config.origin).toBe('http://127.0.0.1:5173');
  });
});
