# Sideleaf on AWS

This directory defines the whole hosted deployment as one CloudFormation stack. It replaces the earlier Vercel project and Supabase database. OpenAI (transcription) and Stripe (billing) remain external providers.

**Status on November 29, 2026: provisioned and serving, with no user data yet.** The `sideleaf` stack runs in `us-east-1` at [d2sjczbf2z4804.cloudfront.net](https://d2sjczbf2z4804.cloudfront.net). Verified live: static files and app routes through CloudFront, the API through the function URL with IAM database sign-in, refusal of direct function URL calls, a synthetic account's sign-up, Terms acceptance, notebook write, origin check and deletion, the hosted migration, and two successful watchdog maintenance calls. Not yet verified live: live transcription and its event stream (no OpenAI key is stored, and capture and the watchdog schedule are off), Stripe, and the browser test suites against this origin. The data cutover below has not been carried out, so accounts and notes are still on the previous hosting at `sideleaf.vercel.app`.

## What runs where

```mermaid
flowchart LR
  Web[Browser] --> CF[CloudFront]
  Native[iOS and iPadOS app] --> CF
  CF -->|static files| S3[S3 web bucket]
  CF -->|/api/* plus origin secret| API[API Lambda, streaming function URL]
  API -->|TLS, IAM token| DB[RDS PostgreSQL]
  API --> SM[Secrets Manager]
  Sched[EventBridge Scheduler, every minute] --> WD[Watchdog Lambda]
  WD -->|two authenticated calls, 30 s apart| CF
  Admin[Admin Lambda, invoked by the owner] -->|migrations, data copy| DB
  Web -->|Microphone WebRTC| AI[OpenAI Realtime]
  API -->|Session setup and text observer| AI
  API --> Stripe[Stripe]
```

| Previously                               | Now                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------- |
| Vercel static output                     | S3 bucket behind CloudFront, private to the distribution                                |
| Vercel Node function (`api/index.ts`)    | `server/aws/api.ts` on Lambda (Node.js 24, arm64) with a response-streaming URL         |
| Supabase Postgres through Supavisor      | RDS PostgreSQL 17, `db.t4g.micro`, encrypted, seven days of backups                     |
| Database password in `DATABASE_URL`      | No runtime password: the API signs a 15-minute IAM token for each new connection        |
| Supabase migrations                      | `server/migrations/hosted_*.sql` around `001_notebook.sql`, applied by the admin Lambda |
| Supabase pg_cron, pg_net and Vault       | EventBridge Scheduler, `server/aws/watchdog.ts` and Secrets Manager                     |
| Vercel environment variables             | Secrets Manager for secrets, stack parameters for flags                                 |
| `vercel.json` rewrites and cache headers | CloudFront behaviors, two CloudFront Functions and S3 object cache headers              |

The request path keeps its earlier shape. The function still has a 300-second limit and capture still rolls its observer at about 225 seconds. Production startup still applies no DDL.

## Security posture

- **CloudFront is the only way in.** The function URL is public, because CloudFront's signed access to function URLs requires browsers to hash every request body. Instead CloudFront adds a generated secret header and `server/aws/edge.ts` refuses any request without it.
- **Request origin and address are restated, not trusted.** The function rebuilds each request on the public origin and replaces the forwarded-address chain with the address CloudFront observed, so authentication rate limits cannot be dodged with a forged header.
- **The database endpoint is reachable from the internet.** The functions run outside the VPC so they can reach OpenAI and Stripe without a NAT gateway, and they have no fixed address to allow. This matches the earlier Supabase pooler, which was also public. Protection is: mandatory TLS with full certificate and hostname verification against the bundled RDS trust store, a runtime role with no password that can only sign in with an IAM token issued to the API function's role, and an administrator password that RDS generates, stores and rotates. Moving the database fully private means running the API in the VPC with a NAT gateway (about $33 a month more) or on Fargate.
- **Least privilege between functions.** Only the admin function can read the administrator password. The API cannot change the schema: `sideleaf_runtime` has table CRUD in the private `sideleaf` schema, append-only access to legal acceptances, and nothing else. The watchdog can read only its own bearer secret.
- **Row security** stays on for every table with access limited to the backend role. Hono and Better Auth enforce which account owns which row, as before.

## Expected cost

Approximate monthly cost for the beta in `us-east-1`, before any free tier: RDS `db.t4g.micro` with 20 GB about $15, Secrets Manager (six secrets) about $2.40, watchdog Lambda about $2.50, CloudFront, S3, API Lambda and logs under $2 at beta traffic. Roughly $20 to $25 in total.

## Deploy

Requirements: Node.js 24, the AWS CLI v2 signed in to the target account, and a default region. The existing stack was first created through the AWS API with the same template, so `npm run deploy:aws` updates it in place.

```powershell
npm ci
npm run deploy:aws
```

The script builds the web app and function bundles, uploads the function code to a deployment bucket, creates or updates the `sideleaf` stack, applies the repeatable schema migration through the admin function, uploads the web app and invalidates CloudFront. The first run takes about 15 minutes, mostly the database and distribution. It prints the public origin when it finishes.

Stack parameters are remembered between deploys. Change one by naming it:

```powershell
npm run deploy:aws -- CaptureWatchdogEnabled=true CaptureEnabled=true
npm run deploy:aws -- DomainName=notes.example.com CertificateArn=arn:aws:acm:us-east-1:...
```

A custom domain needs an ACM certificate in `us-east-1` and a DNS record pointing at the distribution. Without one the app is served from the distribution's `cloudfront.net` address.

### Provider credentials

The stack generates the session signing secret, the watchdog bearer secret and the CloudFront origin secret. The owner enters provider credentials, with hidden input and no secret file:

```powershell
scripts\set-openai-key.cmd
scripts\set-stripe-key.cmd
node scripts/set-provider-secret.mjs STRIPE_WEBHOOK_SECRET
npm run deploy:aws
```

Functions read secrets when a new execution environment starts. Every deploy starts new ones, which is why a deploy follows a credential change.

### Enabling password reset email

1. `npm run deploy:aws -- EmailDomain=example.com` creates the Amazon SES identity. The stack outputs list three CNAME records.
2. Add those records to the domain's DNS and wait for SES to show the domain as verified.
3. Ask AWS for SES production access. Until it is granted, SES only delivers to addresses verified in the same account.
4. `npm run deploy:aws -- EmailReady=true` turns the feature on. Mail is sent from `sideleaf@<EmailDomain>`.

### Enabling capture

Deploy with `CaptureWatchdogEnabled=true` first. That turns on the schedule: each minute the watchdog calls `GET /api/capture/maintenance` twice, 30 seconds apart, with the generated bearer secret. Confirm in the watchdog function's log group that calls return 200, then deploy with `CaptureEnabled=true`. The API still fails closed unless a healthy maintenance call happened within the last 90 seconds.

## Cutover from the previous hosting

The data copy is one transaction on the new database: either every table arrives with matching row counts or nothing changes. It refuses to run unless the new database is empty.

1. Deploy the stack and confirm `<origin>/api/health` and sign-up with a synthetic account. Delete that account afterwards so the database is empty again.
2. Choose a quiet window. Turn capture off on the old deployment and stop writes to it, for example by pausing the Vercel project. Notes edited in a browser during the window stay in that browser's draft store, but they belong to the old origin and will not follow the user.
3. Store the previous database's connection URL in the cutover secret (stack output `CutoverSecretArn`) as `{"url":"postgresql://..."}`. Use Supabase's **session pooler** address: the direct address is IPv6 only and Lambda connects over IPv4.
4. Run the copy and check the counts it returns:

   ```powershell
   aws lambda invoke --function-name <AdminFunctionName> --cli-binary-format raw-in-base64-out `
     --payload '{"action":"copy","confirm":"copy the previous database into the empty AWS database"}' copy.json
   ```

   `{"action":"status"}` reports the new database's row counts at any time. Rate-limit counters and watchdog freshness are not copied.

5. Point clients at the new origin: set `NativeAPI.origin` in `native/Sources/NativeAPI.swift`, update the Stripe webhook endpoint to `<origin>/api/billing/webhook` and store its new signing secret, and add the origin to any Google OAuth client.
6. Clear the cutover secret, then deploy with `Cutover=false` to delete it. Remove `deploy/aws/cutover/` from the repository. After a period of confidence, delete the Supabase project and the Vercel project.

Things that do not carry over: browser sessions and offline drafts are bound to the old origin, so web users sign in again at the new address. The stack generates a new session signing secret, so native bearers issued by the old deployment stop working and native users sign in again. The Privacy Notice in `shared/legal.ts` still names the previous hosting providers; changing it creates a new Terms version that every account must accept, so it is the owner's decision when to do that.

## Behavior that differs from the previous hosting

- **Concurrency limit.** A new AWS account allows 10 concurrent Lambda executions in total. Every in-flight request and every open transcript stream uses one. Request an increase of the Lambda concurrent executions quota in Service Quotas before opening the beta to more than a few simultaneous users.
- **Cold starts.** The first request to a new function environment took about 9 seconds in the first live check, and later requests about half a second. Bundle minification and provisioned concurrency are the available remedies if this matters.

- **Disconnects during a live transcript stream.** A function URL does not tell the function that the browser went away. The stream loop then ends at the next state change, lease expiry or the 225-second rollover instead of immediately. Session cleanup, metering and the watchdog are unaffected.
- **Database connections across pauses.** Lambda freezes an idle environment, so pooled connections can go stale. Each request yields once before touching the database so the pool's overdue idle timers retire them first. Connections are reused within a burst and reopened after a pause.
- **One environment.** There are no preview deployments. A second stack name (`SIDELEAF_STACK=sideleaf-staging`) creates a fully separate copy, including its own database, which the previous preview deployments did not have.

## Files

| File                                            | Purpose                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------ |
| `template.yaml`                                 | Every AWS resource                                                 |
| `build.mjs`                                     | Bundles the three functions into `dist/lambda/`                    |
| `deploy.mjs`                                    | Build, package, deploy, migrate, upload, invalidate                |
| `cutover/supabase-root-2021.crt`                | Previous provider's public root certificate, used only by the copy |
| `../../server/aws/api.ts`, `edge.ts`            | Lambda entry and the CloudFront guard                              |
| `../../server/aws/runtime.ts`                   | Secrets, public origin and IAM database tokens                     |
| `../../server/aws/admin.ts`, `hosted-schema.ts` | Migrations, row counts and the data copy                           |
| `../../server/aws/watchdog.ts`                  | Capture supervision                                                |
| `../../server/cloud.ts`                         | Shared hosted initialization with sanitized failure                |
