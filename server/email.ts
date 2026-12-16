import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

export type Email = { to: string; subject: string; text: string };
export type SendEmail = (email: Email) => Promise<void>;

// Without a sender address there is no way to deliver mail, so the features
// that depend on it stay hidden instead of failing after someone asks.
export function emailSender(
  from = process.env.EMAIL_FROM?.trim(),
  client?: { send: (command: SendEmailCommand) => Promise<unknown> },
): SendEmail | undefined {
  if (!from) return undefined;
  const ses = client ?? new SESv2Client({});
  return async ({ to, subject, text }) => {
    await ses.send(
      new SendEmailCommand({
        FromEmailAddress: from,
        Destination: { ToAddresses: [to] },
        Content: {
          Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: { Text: { Data: text, Charset: 'UTF-8' } },
          },
        },
      }),
    );
  };
}

// The token travels in the fragment, which browsers never send to a server, so
// it cannot appear in CloudFront or API logs.
export function passwordResetEmail(origin: string, to: string, token: string): Email {
  const link = `${origin}/reset-password#token=${encodeURIComponent(token)}`;
  return {
    to,
    subject: 'Choose a new Sideleaf password',
    text: [
      'Someone asked to reset the password for this Sideleaf account.',
      '',
      'Choose a new password here. The link works once, for one hour:',
      link,
      '',
      'If this was not you, ignore this email. Your password has not changed.',
    ].join('\n'),
  };
}
