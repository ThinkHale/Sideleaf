import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { bearer } from 'better-auth/plugins';
import type { Database } from './database.js';
import type { Config } from './config.js';
import { passwordAuthEnabled } from './config.js';
import { passwordResetEmail, type SendEmail } from './email.js';
import * as schema from './schema.js';
export function createAuth(db: Database, config: Config, sendEmail?: SendEmail) {
  return betterAuth({
    appName: config.name,
    baseURL: config.origin,
    secret: config.secret,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    plugins: [bearer({ requireSignature: true })],
    trustedOrigins: [config.origin],
    emailAndPassword: {
      enabled: passwordAuthEnabled(config),
      minPasswordLength: 10,
      resetPasswordTokenExpiresIn: 60 * 60,
      // Whoever knew the old password is signed out everywhere.
      revokeSessionsOnPasswordReset: true,
      ...(sendEmail
        ? {
            sendResetPassword: async ({ user, token }) => {
              try {
                await sendEmail(passwordResetEmail(config.origin, user.email, token));
              } catch {
                // The reply must not reveal that this address has an account,
                // and provider errors can contain the address itself.
                console.error('A password reset email could not be sent.');
              }
            },
          }
        : {}),
    },
    socialProviders:
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: process.env.GOOGLE_CLIENT_ID,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            },
          }
        : {},
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    advanced: { useSecureCookies: config.production },
    rateLimit: {
      enabled: true,
      storage: config.production ? 'database' : 'memory',
      window: 60,
      max: 60,
      customRules: {
        '/request-password-reset': { window: 60, max: 3 },
        ...(!config.production
          ? {
              '/sign-up/email': { window: 60, max: 30 },
              '/sign-in/email': { window: 60, max: 30 },
            }
          : {}),
      },
    },
    logger: { disabled: true },
  });
}
