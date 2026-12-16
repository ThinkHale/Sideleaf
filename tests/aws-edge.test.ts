import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { behindCloudFront, ORIGIN_SECRET_HEADER, VIEWER_IP_HEADER } from '../server/aws/edge';

const origin = 'https://notes.example.com';
const functionUrl = 'https://synthetic.lambda-url.us-east-1.on.aws';
const secret = 'synthetic-origin-secret-000000000000000000';
const seen: Request[] = [];
const app = {
  fetch: async (request: Request) => {
    seen.push(request);
    return Response.json({ body: await request.text() });
  },
};
const prepare = vi.fn<() => Promise<void>>();

beforeEach(() => {
  seen.length = 0;
  prepare.mockReset().mockResolvedValue(undefined);
  vi.stubEnv('SIDELEAF_ORIGIN_SECRET', secret);
  vi.stubEnv('APP_ORIGIN', origin);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function forwarded(headers: Record<string, string> = {}, init: RequestInit = {}) {
  return new Request(`${functionUrl}/api/pages/one?history=2`, {
    ...init,
    headers: { [ORIGIN_SECRET_HEADER]: secret, ...headers },
  });
}

describe('requests arriving through CloudFront', () => {
  it.each([
    ['no secret', {}],
    ['a wrong secret', { [ORIGIN_SECRET_HEADER]: 'synthetic-origin-secret-000000000000000001' }],
    ['a shorter secret', { [ORIGIN_SECRET_HEADER]: 'synthetic' }],
  ])('refuses a direct function URL call with %s', async (_name, headers) => {
    const response = await behindCloudFront(app, prepare).fetch(
      new Request(`${functionUrl}/api/health`, { headers }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(seen).toHaveLength(0);
  });

  it('restates the request on the public origin with its method, body and cookies', async () => {
    const response = await behindCloudFront(app, prepare).fetch(
      forwarded(
        { cookie: 'session=synthetic', origin, 'content-type': 'application/json' },
        { method: 'PUT', body: '{"title":"Draft"}' },
      ),
    );
    expect(await response.json()).toEqual({ body: '{"title":"Draft"}' });
    expect(seen[0].url).toBe(`${origin}/api/pages/one?history=2`);
    expect(seen[0].method).toBe('PUT');
    expect(seen[0].headers.get('cookie')).toBe('session=synthetic');
    expect(seen[0].headers.get('origin')).toBe(origin);
    expect(seen[0].headers.get('x-forwarded-host')).toBe('notes.example.com');
  });

  it('never passes the shared secret on to the application', async () => {
    await behindCloudFront(app, prepare).fetch(forwarded());
    expect(seen[0].headers.has(ORIGIN_SECRET_HEADER)).toBe(false);
  });

  it('replaces a caller-supplied forwarded chain with the address CloudFront observed', async () => {
    await behindCloudFront(app, prepare).fetch(
      forwarded({
        'x-forwarded-for': '203.0.113.9, 198.51.100.7',
        [VIEWER_IP_HEADER]: '192.0.2.44',
      }),
    );
    expect(seen[0].headers.get('x-forwarded-for')).toBe('192.0.2.44');
    expect(seen[0].headers.has(VIEWER_IP_HEADER)).toBe(false);
  });

  it('drops a forwarded chain it cannot vouch for', async () => {
    await behindCloudFront(app, prepare).fetch(forwarded({ 'x-forwarded-for': '203.0.113.9' }));
    expect(seen[0].headers.has('x-forwarded-for')).toBe(false);
  });

  it('answers 503 without detail when settings cannot be loaded, then recovers', async () => {
    prepare.mockRejectedValueOnce(new Error('arn:aws:secretsmanager:private'));
    const guarded = behindCloudFront(app, prepare);
    const failed = await guarded.fetch(forwarded());
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain('secretsmanager');
    expect((await guarded.fetch(forwarded())).status).toBe(200);
  });

  it('fails closed when no shared secret is configured', async () => {
    vi.stubEnv('SIDELEAF_ORIGIN_SECRET', '');
    const response = await behindCloudFront(app, prepare).fetch(
      new Request(`${functionUrl}/api/health`, { headers: { [ORIGIN_SECRET_HEADER]: '' } }),
    );
    expect(response.status).toBe(503);
    expect(seen).toHaveLength(0);
  });
});
