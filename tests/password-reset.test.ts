import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import { emailSender, type Email } from '../server/email';
import { rateLimit } from '../server/schema';
import type { Config } from '../server/config';

const origin = 'https://sideleaf-reset.example';
const email = 'reset@example.test';
const oldPassword = 'synthetic-old-password-47';
const newPassword = 'synthetic-new-password-48';
const config: Config = {
  origin,
  production: true,
  secret: 'synthetic-test-secret-0000000000000000000000000',
  name: 'Sideleaf test',
  freeMinutes: 120,
  meetingMinutes: 60,
  price: 29,
};
let storage: Awaited<ReturnType<typeof openDatabase>>;
let sent: Email[] = [];
const sendEmail = vi.fn(async (message: Email) => void sent.push(message));

function request(app: ReturnType<typeof createApp>, path: string, body?: unknown, cookie = '') {
  return app.request(`${origin}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      origin,
      cookie,
      'content-type': 'application/json',
      'x-forwarded-for': '203.0.113.30',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const token = (message: Email) => /#token=(\S+)/.exec(message.text)?.[1];

beforeAll(async () => {
  storage = await openDatabase(undefined, ':memory:');
  vi.stubEnv('ENABLE_PASSWORD_AUTH', 'true');
  const signup = await request(createApp(storage.db, config), '/auth/sign-up/email', {
    email,
    password: oldPassword,
    name: 'Reset Tester',
  });
  expect(signup.status).toBe(200);
});
beforeEach(async () => {
  vi.stubEnv('ENABLE_PASSWORD_AUTH', 'true');
  vi.stubEnv('EMAIL_FROM', undefined);
  sent = [];
  sendEmail.mockClear();
  await storage.db.delete(rateLimit);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => storage.close());

describe.sequential('password reset', () => {
  it('is neither advertised nor available without a sender', async () => {
    const app = createApp(storage.db, config);
    expect(await (await request(app, '/config')).json()).toMatchObject({ passwordReset: false });
    const response = await request(app, '/auth/request-password-reset', { email });
    expect(response.status).toBe(400);
  });

  it('changes the password once, and signs out existing sessions', async () => {
    const app = createApp(storage.db, config, { sendEmail });
    expect(await (await request(app, '/config')).json()).toMatchObject({ passwordReset: true });
    const signin = await request(app, '/auth/sign-in/email', { email, password: oldPassword });
    const cookie = signin.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    expect((await request(app, '/legal/status', undefined, cookie)).status).toBe(200);

    expect((await request(app, '/auth/request-password-reset', { email })).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    expect(sent[0].text).toContain(`${origin}/reset-password#token=`);

    const change = { newPassword, token: token(sent[0]) };
    expect((await request(app, '/auth/reset-password', change)).status).toBe(200);
    const reused = await request(app, '/auth/reset-password', change);
    expect(reused.status).toBe(400);
    expect((await reused.json()).code).toBe('INVALID_TOKEN');

    expect((await request(app, '/legal/status', undefined, cookie)).status).toBe(401);
    await storage.db.delete(rateLimit);
    const before = await request(app, '/auth/sign-in/email', { email, password: oldPassword });
    expect(before.status).toBe(401);
    const after = await request(app, '/auth/sign-in/email', { email, password: newPassword });
    expect(after.status).toBe(200);
  });

  it('answers the same for unknown addresses and for delivery failures', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createApp(storage.db, config, { sendEmail });
    const unknown = await request(app, '/auth/request-password-reset', {
      email: 'nobody@example.test',
    });
    expect(sendEmail).not.toHaveBeenCalled();
    sendEmail.mockRejectedValueOnce(new Error(`rejected ${email}`));
    const failed = await request(app, '/auth/request-password-reset', { email });
    expect(failed.status).toBe(unknown.status);
    expect(await failed.json()).toEqual(await unknown.json());
    expect(log.mock.calls.flat().join(' ')).not.toContain(email);
    log.mockRestore();
  });

  it('limits how often one address can ask', async () => {
    const app = createApp(storage.db, config, { sendEmail });
    const statuses = [];
    for (let attempt = 0; attempt < 4; attempt++)
      statuses.push((await request(app, '/auth/request-password-reset', { email })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('sends through SES from the configured address only', async () => {
    expect(emailSender('')).toBeUndefined();
    const send = vi.fn(async () => undefined);
    await emailSender('Sideleaf <sideleaf@example.test>', { send })!({
      to: email,
      subject: 'Subject',
      text: 'Text',
    });
    expect(send.mock.calls[0]).toMatchObject([
      {
        input: {
          FromEmailAddress: 'Sideleaf <sideleaf@example.test>',
          Destination: { ToAddresses: [email] },
        },
      },
    ]);
  });
});
