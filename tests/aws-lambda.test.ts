import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

const mocks = vi.hoisted(() => ({ secrets: vi.fn(), origin: vi.fn(), cloud: vi.fn() }));
vi.mock('../server/aws/runtime', () => ({
  loadSecrets: mocks.secrets,
  loadOrigin: mocks.origin,
  databasePassword: () => undefined,
}));
vi.mock('../server/cloud', async (original) => ({
  ...(await original<typeof import('../server/cloud')>()),
  createCloudHandler: mocks.cloud,
}));

const origin = 'https://notes.example.com';
const secret = 'synthetic-origin-secret-000000000000000000';
type Written = {
  metadata?: { statusCode: number; headers: Record<string, string>; cookies: string[] };
  chunks: string[];
  ended: boolean;
};

// The managed runtime supplies this global. The stand-in records what a
// function URL would send back to the caller.
function runtime() {
  vi.stubGlobal('awslambda', {
    streamifyResponse: (run: unknown) => run,
    HttpResponseStream: {
      from: (stream: { written: Written }, metadata: Written['metadata']) => {
        stream.written.metadata = metadata;
        return stream;
      },
    },
  });
}
function responseStream() {
  const written: Written = { chunks: [], ended: false };
  return {
    written,
    write: (chunk: Uint8Array | string) =>
      void written.chunks.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)),
    end: () => void (written.ended = true),
  };
}
function event(
  path: string,
  options: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    cookies?: string[];
  } = {},
) {
  return {
    version: '2.0',
    rawPath: path.split('?')[0],
    rawQueryString: path.split('?')[1] || '',
    cookies: options.cookies,
    headers: { 'x-sideleaf-origin-secret': secret, ...options.headers },
    requestContext: {
      domainName: 'synthetic.lambda-url.us-east-1.on.aws',
      http: { method: options.method || 'GET' },
    },
    body: options.body ? Buffer.from(options.body).toString('base64') : undefined,
    isBase64Encoded: Boolean(options.body),
  };
}
async function invoke(input: ReturnType<typeof event>) {
  const { handler } = (await import('../server/aws/api')) as unknown as {
    handler: (event: unknown, stream: unknown, context: unknown) => Promise<void>;
  };
  const stream = responseStream();
  await handler(input, stream, {});
  return stream.written;
}

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  runtime();
  mocks.secrets.mockImplementation(async () => void vi.stubEnv('SIDELEAF_ORIGIN_SECRET', secret));
  mocks.origin.mockImplementation(async () => void vi.stubEnv('APP_ORIGIN', origin));
  const app = new Hono();
  app.post('/api/echo', async (c) => {
    c.header('Set-Cookie', 'session=synthetic; Path=/; HttpOnly', { append: true });
    c.header('Set-Cookie', 'other=1; Path=/', { append: true });
    return c.json({ url: c.req.url, cookie: c.req.header('cookie'), body: await c.req.text() });
  });
  app.get('/api/events', (c) =>
    streamSSE(c, async (stream) => {
      await stream.writeSSE({ event: 'ready', data: '{}' });
      await stream.sleep(5);
      await stream.writeSSE({ event: 'segment', data: '{"text":"hello"}' });
    }),
  );
  mocks.cloud.mockReturnValue(app);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Lambda function URL entry', () => {
  it('serves a function URL request as a request to the public origin', async () => {
    const written = await invoke(
      event('/api/echo?page=2', {
        method: 'POST',
        body: 'draft notes',
        cookies: ['a=1', 'b=2'],
        headers: { origin },
      }),
    );
    expect(written.metadata?.statusCode).toBe(200);
    expect(written.metadata?.cookies).toEqual([
      'session=synthetic; Path=/; HttpOnly',
      'other=1; Path=/',
    ]);
    expect(JSON.parse(written.chunks.join(''))).toEqual({
      url: `${origin}/api/echo?page=2`,
      cookie: 'a=1; b=2',
      body: 'draft notes',
    });
    expect(written.ended).toBe(true);
  });

  it('streams server-sent events as they are written', async () => {
    const written = await invoke(event('/api/events'));
    expect(written.metadata?.headers['content-type']).toContain('text/event-stream');
    expect(written.chunks.length).toBeGreaterThan(1);
    expect(written.chunks.join('')).toContain('event: segment\ndata: {"text":"hello"}');
    expect(written.ended).toBe(true);
  });

  it('refuses a caller that did not come through CloudFront', async () => {
    const written = await invoke(
      event('/api/echo', { headers: { 'x-sideleaf-origin-secret': 'x' } }),
    );
    expect(written.metadata?.statusCode).toBe(403);
  });

  it('loads secrets and the origin once across requests', async () => {
    await invoke(event('/api/events'));
    const { handler } = (await import('../server/aws/api')) as unknown as {
      handler: (event: unknown, stream: unknown, context: unknown) => Promise<void>;
    };
    await handler(event('/api/events'), responseStream(), {});
    expect(mocks.secrets).toHaveBeenCalledOnce();
    expect(mocks.origin).toHaveBeenCalledOnce();
  });
});
