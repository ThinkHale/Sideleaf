# Sideleaf

A working beta of an AI-assisted meeting notebook. It provides authenticated notes, preparation, editable ink, semantic text marking, versioned saves, offline recovery, exports, and live OpenAI transcription. Server-enforced allowances and Stripe Checkout/portal are implemented; purchases await Stripe account configuration and sandbox verification.

Product repository: [ThinkHale/Sideleaf](https://github.com/ThinkHale/Sideleaf). Sideleaf is the product name; `PRODUCT_NAME` can override the runtime display name. The supplied Sideleaf logo package is integrated into the web app and native source. Asset mappings and usage are recorded in [branding.md](docs/branding.md).

Hosting is moving to AWS: CloudFront and S3 serve the web app, a streaming Lambda function runs the Hono API, RDS PostgreSQL holds the data and Better Auth owns accounts. That deployment is described in [deploy/aws](deploy/aws/README.md) and is live at [d2sjczbf2z4804.cloudfront.net](https://d2sjczbf2z4804.cloudfront.net) with an empty database. Until the data cutover is carried out, existing accounts and notes remain on the previous Vercel and Supabase hosting at [sideleaf.vercel.app](https://sideleaf.vercel.app), where verified database TLS and live account, persistence, conflict, ownership, export and deletion checks passed. Shared web/native credential locations and the Mac handoff are described in [hosting-secrets.md](docs/hosting-secrets.md).

## Run locally

Node.js 24 is required. From this repository:

```powershell
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Create a local account, then create a blank page or choose the explicitly labeled synthetic example. No cloud credentials are needed for this slice. The frontend reloads automatically; restart `npm run dev` after backend edits.

The API listens on 127.0.0.1:3001. Development uses actual embedded PostgreSQL through PGlite, with Better Auth account/session persistence. Data and the generated development authentication secret live under `%LOCALAPPDATA%/MeetingNotebook/<checkout-hash>/`, outside the OneDrive source tree. `APP_DATA_DIR` overrides this location. On other operating systems the default base is `~/.local/share`. Do not run two API processes against the same embedded database.

The original `MeetingNotebook` data-directory name and `meeting-notebook-v1` IndexedDB name are intentionally retained so the Sideleaf rename preserves existing accounts, notes, and offline drafts.

To try the built PWA and offline reload, stop the development server first:

```powershell
npm run build
npm run preview
```

Then open http://127.0.0.1:3001. `preview` serves the built assets with local development authentication. It does not enable cloud features. Visit once online before going offline. Creating an account or notebook still needs the API; creating pages in an existing cached notebook and editing manual notes can work offline.

## Implemented

- Better Auth sign-up/sign-in locally, explicit email/password opt-in for the hosted beta, isolated accounts, optional Google authentication configuration, server-enforced ownership, and versioned Terms/recording-responsibility acceptance. Hosted authentication rate limits use database storage shared across Vercel instances.
- Notebooks, pages, typed notes, heading blocks, basic pressure-bearing ink data, drawing, erasing, moving individual ink strokes, undo/redo, search, and preparation templates.
- Explicit Type, Write, Mark, Select, and Erase tools. Write circles are ordinary ink. Mark circles select enclosed words and create independently stored semantic marks. Mouse, touch pointer events, keyboard text selection, and keyboard ink movement are supported in source; see the tested platforms below.
- Important marks, editable follow-up questions and action drafts, addressed/dismissed/later states, and at most two open questions in the margin. Questions use a clearly user-owned deterministic starter, not AI inference.
- IndexedDB drafts, debounced server saves, compare-and-swap versions, idempotency keys, retained revision history, and a conflict flow that keeps both pages. Cross-tab draft displacement is retained in device recovery.
- Markdown, plain text, account JSON, and print/PDF. Excluded notes and their marks are omitted from ordinary exports, while full data export retains them. PDF renders ink separately from reflowed text.
- Responsive library, notebook, preparation and settings; centered focus mode; accurate microphone status; keyboard labels and reduced-motion handling.
- Live microphone transcription over WebRTC, server-confirmed transcript storage, pause/resume, connection cleanup and authenticated usage accounting. No saved audio recordings or offline audio queue.
- Free and Pro plan UI, server-authoritative entitlements, Stripe Checkout, customer portal, signed webhooks, cancellation and refund handling. Payments stay disabled until Stripe is configured.
- Native SwiftUI/SwiftData/PencilKit source for iPhone and iPad, with email/password sign-in, account-scoped offline caching, versioned legal acceptance, revision-based synchronization for typed text, semantic marks and saved on-device transcript text, plus native anchor tests. Build `6` targets iOS/iPadOS 26 or later and includes the audio-engine lifecycle hardening for the reported microphone-start crash. No simulator was booted, XCTest did not execute, and physical-device behavior remains unverified. PencilKit ink remains device-only.
- Native build `8` source rebuilds the iPhone app around the meeting: one Start action, live follow-up questions and next steps derived on device by written rules over what was said, revised as the conversation answers them, a recap that becomes anchored marks on a page, and opt-in local reminders. What the person asks, keeps or dismisses changes what is suggested next, as a visible tally that can be cleared. An optional voice profile, recorded once in settings, lets Sideleaf tell the owner's voice from the room's, so a promise they made and a promise they were made stop landing on the same list. It adds a Home Screen and Lock Screen widget with an iOS control, Siri phrases, and an Apple Watch companion carrying start, stop and the current questions. Build `8` compiles and archives cleanly in Xcode Cloud, but has never run: no test has executed, and its export is blocked until the widget and watch bundle identifiers and the Sideleaf App Group are registered with Apple. See [native setup](native/README.md).

## Verification commands

```powershell
npm run check
npm run test:e2e
npm run test:pwa
```

Install the test browser once with `npx playwright install chromium`. `test:e2e` can reuse the running development server. `test:pwa` starts a separate built app on port 4173 with its own temporary database. Test accounts use synthetic `example.test` addresses. Test images/PDFs are written under the operating system temporary directory in `meeting-notebook-qa`.

`npm run format` formats the web, API, contracts, tests and documentation. The local SQL migration `server/migrations/001_notebook.sql` is applied at development startup. `npm run db:migrate` applies that local/general PostgreSQL migration explicitly while the embedded API is stopped. The hosted database gets the same table definitions inside a private schema, wrapped by `server/migrations/hosted_010_schema.sql` and `hosted_020_access.sql` and applied by a separate administrative function; the production request-serving process never runs schema DDL.

The current `npm run check` pass includes the production build and 172 passing Vitest tests across 18 files. The 16 browser end-to-end tests and the built-PWA test also passed locally. On the previous hosting, synthetic speech passed the real OpenAI connection, server-confirmed transcript storage, microphone pause and session closure. Synthetic test accounts were removed. Detailed evidence and remaining native/payment validation are recorded in [status.md](docs/status.md).

## Deployment configuration

`npm run deploy:aws` builds the web app and three Lambda bundles and deploys the CloudFormation stack in `deploy/aws/template.yaml`. CloudFront serves `dist/web` from a private S3 bucket and forwards `/api/*` to the API function in `server/aws/api.ts`. That function initializes Hono and a bounded PostgreSQL pool, checks access to the auth table, and streams responses so the live transcript event stream stays open. It accepts only requests that carry CloudFront's origin secret. The Dockerfile remains an alternative runtime, not a dependency of this deployment.

RDS PostgreSQL holds the 16-table private `sideleaf` schema, including immutable, content-fingerprinted legal-acceptance records. The API signs in as the restricted `sideleaf_runtime` role with a short-lived IAM token instead of a password, over TLS verified against the bundled RDS trust store; Better Auth remains the identity system. EventBridge Scheduler and a small watchdog function supervise expired transcription calls with a bearer secret held in Secrets Manager.

The session signing secret, watchdog secret and CloudFront origin secret are generated by the stack and kept in Secrets Manager, alongside the provider credentials the owner enters. Email/password login is on by default through the `EnablePasswordAuth` stack parameter; email verification and password-reset delivery are not implemented. Google login remains optional and unverified. There are no preview deployments: a second stack name creates a separate environment with its own database. Setup, cost, security posture and the cutover from the previous hosting are in [deploy/aws/README.md](deploy/aws/README.md).

Local `.env` overrides are optional and no secrets belong in `.env.example`. Keep real development credentials outside this OneDrive checkout or inject them into the API process environment. Never place database, OpenAI, or authentication secrets in `VITE_*` variables or native app files. Mac native development needs the shared API contract and user sessions, not AWS credentials or a database client.

## Current boundary

Live web transcription and assisted usage accounting are implemented. Account creation now requires acceptance of the current Terms and a recording-law responsibility acknowledgement; later Terms versions gate sync and capture while preserving sign-out, subscription management, account export, and deletion. Native sign-in and revision-based synchronization are implemented for typed text, semantic marks and saved on-device transcript text; PencilKit ink remains local until owned artifact routes and a shared editing contract exist. Real text-AI coaching and grounded summaries remain unfinished; build `8`'s meeting suggestions are deterministic rules over the transcript, not inference. The universal iPhone/iPad build `8`, its widget and its watch companion have never been compiled, and the App Group and background-audio capabilities are not yet provisioned. Stripe purchase activation and native store billing need their provider setup and end-to-end validation. The universal iPhone/iPad build `6` has not been exercised in a booted simulator or on physical iPhone/iPad hardware. The API and legal-page changes in this commit also require hosted deployment verification and launch counsel review.

See [status and continuation checklist](docs/status.md), [architecture](docs/architecture.md), [privacy evidence](docs/privacy.md), [billing design](docs/billing.md), [acceptance tests](docs/acceptance-tests.md), [design comparison](docs/design-review.md), and [native setup](native/README.md).
