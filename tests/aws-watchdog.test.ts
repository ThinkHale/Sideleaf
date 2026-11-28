import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWatchdog } from '../server/aws/watchdog';

const request = vi.fn<typeof fetch>();
const sleep = vi.fn<(milliseconds: number) => Promise<void>>();
const prepare = vi.fn<() => Promise<void>>();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('APP_ORIGIN', 'https://notes.example.com');
  vi.stubEnv('CAPTURE_CRON_SECRET', 'synthetic-watchdog-secret');
  request.mockResolvedValue(new Response('{"ok":true}'));
  sleep.mockResolvedValue(undefined);
  prepare.mockResolvedValue(undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('capture watchdog', () => {
  it('calls authenticated maintenance twice, half a minute apart', async () => {
    const result = await createWatchdog({ fetch: request, sleep, prepare })();
    expect(result).toEqual({ statuses: [200, 200] });
    expect(request).toHaveBeenCalledTimes(2);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe('https://notes.example.com/api/capture/maintenance');
    expect(init?.headers).toEqual({ Authorization: 'Bearer synthetic-watchdog-secret' });
    expect(sleep).toHaveBeenCalledOnce();
    expect(sleep.mock.calls[0][0]).toBeGreaterThan(29000);
    expect(sleep.mock.calls[0][0]).toBeLessThanOrEqual(30000);
  });

  it('still makes the second call when the first fails, and reports without the secret', async () => {
    request.mockRejectedValueOnce(new Error('synthetic network failure'));
    request.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    const result = await createWatchdog({ fetch: request, sleep, prepare })();
    expect(result).toEqual({ statuses: [0, 503] });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      'synthetic-watchdog-secret',
    );
  });

  it('reads its settings once while they keep working', async () => {
    const run = createWatchdog({ fetch: request, sleep, prepare });
    await run();
    await run();
    expect(prepare).toHaveBeenCalledOnce();
  });

  it('reads its settings again after the secret is rejected', async () => {
    const run = createWatchdog({ fetch: request, sleep, prepare });
    request.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await run();
    await run();
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it('refuses to run without an origin or secret', async () => {
    vi.stubEnv('CAPTURE_CRON_SECRET', '');
    await expect(createWatchdog({ fetch: request, sleep, prepare })()).rejects.toThrow(
      'missing its origin or secret',
    );
    expect(request).not.toHaveBeenCalled();
  });
});
