# Hosting and secrets for Sideleaf

Updated November 28, 2026. Hosting is moving from Vercel and Supabase to AWS. The AWS deployment is one CloudFormation stack, provisioned on November 29, 2026 at [d2sjczbf2z4804.cloudfront.net](https://d2sjczbf2z4804.cloudfront.net) with an empty database; setup, cost, security posture and the cutover steps are in [deploy/aws/README.md](../deploy/aws/README.md). Until the data cutover, existing accounts and notes stay on the previous hosting at [sideleaf.vercel.app](https://sideleaf.vercel.app). Stripe billing is implemented, with sandbox credentials/testing still pending. Current evidence is recorded in [status.md](status.md).

## One shared backend

CloudFront serves the built React web app from S3 and forwards `/api/*` to the Node/Hono API on Lambda. Amazon RDS hosts PostgreSQL; Better Auth owns Sideleaf accounts and sessions. The web app uses same-origin `/api/*` routes. Browser microphone audio connects directly to OpenAI over WebRTC, while the server authorizes the session and observes final transcript events. The native app uses the same authenticated HTTPS API for sign-in and revision-based text/mark/transcript synchronization.

```mermaid
flowchart LR
  Web[Web app] --> CF[CloudFront]
  Native[iOS and iPadOS sync] --> CF
  CF --> S3[S3 web bucket]
  CF -->|/api with origin secret| API[Hono API on Lambda]
  Secrets[AWS Secrets Manager] --> API
  API -->|TLS and IAM token| DB[RDS PostgreSQL]
  Web -->|Microphone WebRTC| AI[OpenAI Realtime]
  API -->|Session setup and text observer| AI
  API -->|Configured web billing| Stripe[Stripe]
  Cron[EventBridge Scheduler and watchdog function] -->|Authenticated cleanup| CF
  API -. planned artifacts .-> Files[Private S3 storage]
```

The browser OpenAI path passed a hosted synthetic-microphone test on the previous hosting and has not been repeated on AWS. Stripe still needs a real sandbox test. The native app is distributed through Apple's tooling and only needs the public API URL and its user's session credentials. PencilKit ink remains local.

## Components and execution

| Component                     | Responsibility and status                                                       |
| ----------------------------- | ------------------------------------------------------------------------------- |
| GitHub                        | Source repository                                                               |
| S3 and CloudFront             | Vite build under `dist/web`, private to the distribution                        |
| API Lambda function           | `server/aws/api.ts` initializes Hono for `/api/*` and streams responses         |
| RDS PostgreSQL                | 16 private tables for auth, notes, capture, usage, billing and legal acceptance |
| Better Auth                   | Password hashing, sessions and shared database-backed authentication limits     |
| Scheduler and watchdog Lambda | Capture cleanup calls every 30 seconds with a Secrets Manager bearer secret     |
| Admin Lambda function         | Schema migration and the one-time data copy, invoked only by the owner          |
| OpenAI                        | `gpt-4o-mini-transcribe` WebRTC, observer and saved text                        |
| Stripe                        | Implemented Checkout, portal, webhooks and entitlements; sandbox setup pending  |
| Private S3 storage            | Planned editable ink artifacts and permitted attachments                        |

[deploy/aws/template.yaml](../deploy/aws/template.yaml) is the active definition. The API function has a 300-second limit. Capture intentionally rolls its observer at about 225 seconds, with a disclosed reconnect gap. API responses are not cached by the service worker or CloudFront. There is no Vercel project file in the repository any more.

The API reuses one initialization promise and a bounded `pg.Pool` per warm instance and verifies auth-table access. Failed initialization can retry. The connection goes straight to RDS over TLS verified against the public Amazon RDS trust store bundled at `server/certs/aws-rds-global-bundle.pem`. This bundle is public trust material.

The public origin is the distribution's `cloudfront.net` address or a custom domain given as a stack parameter. The stack publishes it as a Systems Manager parameter that the functions read as `APP_ORIGIN`. Cookies, callbacks and mutation-origin checks must agree with it. The function rebuilds every request on that origin after checking CloudFront's origin secret, because a function URL sees its own host name. Stripe's webhook uses a verified signature instead of browser Origin/session authentication. Watchdog maintenance uses its separate bearer secret.

There are no preview deployments. A second stack name creates a fully separate environment, with its own database and secrets. Billing records still include their Stripe test/live mode so sandbox purchases cannot grant live entitlements.

## Credential locations

Secrets live in AWS Secrets Manager. Functions read them when an execution environment starts; they are not stored in function configuration and are not copied into browser or native bundles. A secret can only set the recognised names below, so it cannot redirect the database or change the runtime mode. Non-secret settings are stack parameters. Changing either requires a new deployment.

| Setting                                         | Secret?          | Location and purpose                                                                  |
| ----------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                  | No               | Set by the stack: host, restricted `sideleaf_runtime` user, verified TLS, no password |
| Database sign-in                                | Yes, short-lived | 15-minute IAM token signed by the API function for each new connection                |
| Database administrator password                 | Yes              | Generated and rotated by RDS in Secrets Manager; readable only by the admin function  |
| `BETTER_AUTH_SECRET`                            | Yes              | Generated by the stack in Secrets Manager, 64 random characters                       |
| `CAPTURE_CRON_SECRET`                           | Yes              | Generated by the stack; read by both the API and the watchdog function                |
| `SIDELEAF_ORIGIN_SECRET`                        | Yes              | Generated by the stack; added by CloudFront to every API request and checked by it    |
| `OPENAI_API_KEY`                                | Yes              | Provider secret, entered by the owner, for Realtime setup, observer and termination   |
| `STRIPE_SECRET_KEY`                             | Yes              | Provider secret for the configured test/live mode                                     |
| `STRIPE_WEBHOOK_SECRET`                         | Yes              | Provider secret: signing secret for the exact Stripe endpoint/environment             |
| `GOOGLE_CLIENT_SECRET`                          | Yes              | Provider secret for optional Google login; unverified                                 |
| `CAPTURE_ENABLED`                               | No               | Stack parameter `CaptureEnabled`, default false                                       |
| `CAPTURE_WATCHDOG_ENABLED`                      | No               | Stack parameter `CaptureWatchdogEnabled`, default false; also turns the schedule on   |
| `STRIPE_PRICE_PRO_MONTHLY`                      | No               | Stack parameter `StripePriceProMonthly`                                               |
| `STRIPE_MODE`                                   | No               | Stack parameter `StripeMode`: `test` for sandbox, `live` for production billing       |
| `STRIPE_BILLING_ENABLED`                        | No               | Stack parameter `StripeBillingEnabled`, default false                                 |
| `ENABLE_PASSWORD_AUTH`                          | No               | Stack parameter `EnablePasswordAuth`, default true for the beta                       |
| `APP_ORIGIN`                                    | No               | Published by the stack from the distribution address or `DomainName`                  |
| `FREE_MONTHLY_MINUTES` / `FREE_MEETING_MINUTES` | No               | Stack parameters, default 120/60                                                      |
| `PRO_PRICE_USD`                                 | No               | Stack parameter `ProPriceUsd`, default 29                                             |
| `GOOGLE_CLIENT_ID`                              | No               | Stack parameter `GoogleClientId`                                                      |

Do not put shared credentials in `VITE_*`, native configuration files or Xcode build settings. Native Keychain storage is only for the user's bearer and cached account identity. Those device-only records form one session state and are cleared together on sign-out or invalidation. The cached identity selects the correct account-scoped offline pages but does not grant API access. Rotating a provider credential should require updating the backend and redeploying, without rebuilding clients. Hosted Stripe Checkout redirects do not require a browser publishable key.

The Windows launchers are `scripts/set-openai-key.cmd` and `scripts/set-stripe-key.cmd`. They prompt with hidden input and save to the stack's provider secret using the AWS credentials configured on that computer, creating no secret file. The shared `scripts/set-provider-secret.mjs` supports OpenAI, Stripe server, Stripe webhook and Google secrets and accepts a stack name as its second argument. The launchers do not create products, publish legal terms, enable charges or prove a working provider integration.

Stripe CLI 1.50.10 is installed at `%LOCALAPPDATA%\Sideleaf\cli\stripe\stripe.exe`. `scripts/connect-stripe.cmd` opens its browser sign-in for the `sideleaf` profile and keeps CLI configuration at `%LOCALAPPDATA%\Sideleaf\secrets\stripe-cli.toml`, outside the OneDrive checkout. The owner needs to create a Stripe account before signing in; billing activation remains pending. CLI account authorization is separate from the server key and endpoint signing secret.

Deploying needs the AWS CLI v2 signed in to the target account. The earlier Vercel and Supabase CLI sign-in launchers have been removed.

## Database, migrations and watchdog

Hosted tables live in the private `sideleaf` schema. `PUBLIC` has no schema, table or database access. The runtime login has schema usage and table CRUD, no schema ownership/DDL, and no RLS bypass. Its role-level search path resolves Drizzle tables to `sideleaf`. RLS allows the backend role; Hono and Better Auth enforce per-account ownership.

The hosted schema is `server/migrations/001_notebook.sql` applied inside the private schema, between `hosted_010_schema.sql` and `hosted_020_access.sql`. Together they establish notebook/auth storage, the seven capture/billing tables, and immutable versioned acceptance rows bound to a SHA-256 fingerprint of the displayed legal bundle, with the backend role limited to SELECT/INSERT on acceptances. Every statement is repeatable, and the admin function runs all three in one transaction on each deploy. This does not establish a complete security or legal audit.

Against a local PostgreSQL 16 server the runtime role resolved its schema and auth table and was denied table creation in either schema, schema creation, extension creation and changes to acceptance rows. Production startup runs no migrations. Local development uses PGlite with `server/migrations/001_notebook.sql`; local accounts and drafts are not automatically imported into the hosted database.

[server/aws/watchdog.ts](../server/aws/watchdog.ts) is invoked by EventBridge Scheduler each minute and calls maintenance twice, 30 seconds apart. Its bearer value comes from Secrets Manager. It has no database access. Capture Start requires health within 90 seconds, and unsuccessful or backlogged cleanup does not refresh the healthy timestamp. Timing, metering and rollout checks are detailed in [live-capture.md](live-capture.md).

## Local development and Mac continuation

Keep real development secrets outside the OneDrive checkout or inject them into the process environment. Local scripts still load repository `.env` when present; an external-secret-file loader is not implemented. Git and Docker exclude local databases, real environment files and generated service metadata. The blank `.env.example` remains trackable. The function bundles contain only bundled server code, the trust store and the migration files.

Continue on the Mac from the same GitHub repository. Node 24 runs the web/API tools. The checked-in native Xcode project opens directly in Xcode 26 or later; `native/project.yml` and XcodeGen maintain its structure, following [native/README.md](../native/README.md). Build `6` targets iPhone and iPad on iOS/iPadOS 26 or later. Complete signing, App Store upload and physical iPhone/iPad testing. Production database, AWS, OpenAI and Stripe credentials do not belong in the Xcode project.

## Verification and outstanding work

The current `npm run check` pass completed the production build and 172 passing Vitest tests across 18 files, including the Lambda entry, the CloudFront guard, secret loading, IAM token signing, the watchdog, the hosted schema and the data copy. The 16 browser end-to-end tests and the built-PWA test also passed locally.

For AWS, the built function bundle was driven through a simulated function URL against a local PostgreSQL 16 server with verified TLS: direct calls without the origin secret were refused, and sign-up, secure session cookies, bearer sign-in, origin checks, legal acceptance, notebook writes, watchdog maintenance, account export and account deletion succeeded as the restricted runtime role. The hosted migration ran repeatedly, and the data copy moved 450 pages and their revisions with identical content. On November 29 the stack was created and the same account flow passed live through CloudFront with IAM database sign-in, along with direct-call refusal and two watchdog maintenance calls. **Not yet verified on AWS:** live transcription, response streaming of its event stream through CloudFront, the scheduler running unattended, and Stripe.

The evidence below this point was gathered on the previous Vercel and Supabase hosting. A real database integration probe with a fake provider returned 200 for capture start/stop and cleaned its exclusively synthetic records. The hosted OpenAI tests passed using `gpt-4o-mini-transcribe` and Chromium synthetic microphone input on September 7, 2026. They verified WebRTC, the server observer/SSE stream, saved transcript text, Pause with all microphone tracks ended and the server session finalized, one complete approximately 225-second rollover with new saved text, Resume and network-loss cleanup. Synthetic accounts were deleted. All of these need repeating on AWS before capture is enabled there. Physical microphone, native capture and repeated long-session reliability remain unvalidated. See [status.md](status.md) for the tested deployment and evidence locations.

Stripe needs credentials, environment-specific Price/webhook/portal configuration and a real sandbox purchase before production activation. See [billing.md](billing.md) for its activation contract.

On the previous hosting, the notebook passed authentication, persistence, ownership, origins, retry/conflict, exports and deletion, plus desktop/phone UI reload persistence. The earlier built-PWA offline/export and capture UI checks remain evidence but were not rerun in the current pass; hosted offline behavior has not been freshly retested. Build `6` still requires runtime testing. XCTest execution, native runtime, the new hosted deployment, email verification/password recovery, private artifact Storage and cloud coaching remain separate work.

The archive sets Boolean `ITSAppUsesNonExemptEncryption = false`, which matches the current native use of operating-system HTTPS and Keychain services and should prevent App Store Connect from asking the standard export-compliance question for every unchanged build. This declaration is the owner's compliance responsibility and must be reviewed again if a dependency or feature adds cryptographic functionality, VPN behavior or encryption beyond exempt operating-system services.

Sideleaf does not save audio recordings. Browser WebRTC audio and OpenAI's published provider retention are different parts of that disclosure. The implemented flow and remaining verification are documented in [privacy.md](privacy.md).
