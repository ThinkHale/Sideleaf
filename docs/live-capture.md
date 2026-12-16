# Live capture implementation and setup

The browser has an OpenAI Realtime transcription path. On September 7, 2026, hosted Chromium tests with synthetic microphone input passed real OpenAI transcription, database text persistence, Pause/Resume, one complete rollover and network-loss cleanup. Those tests ran on the previous Vercel and Supabase hosting; the AWS deployment in [deploy/aws](../deploy/aws/README.md) has not repeated them yet. Capture requires healthy session supervision. Native build `7` has a separate on-device transcription path, audio-engine lifecycle hardening, and an explicitly sendable real-time tap callback so Swift 6 does not enforce main-actor isolation on AVFoundation's audio queue. Physical microphone and native runtime validation remain separate work. See [verification status](status.md) for the exact scope and evidence.

## Native on-device transcription boundary

Build `8` moves native capture out of a per-page sheet and into a meeting: the person picks a kind, optionally writes down what the conversation is for, starts once, and reviews a recap when it ends. A deterministic on-device engine reads the finalized transcript text as it arrives and offers follow-up questions, commitments, decisions, named dates and uncovered plan points. It matches written rules against the words that were said, keeps the source sentence for every suggestion, sends nothing anywhere, and is not a model inference. The app also declares the `audio` background mode so a meeting is not cut short by a locked screen; that behavior is unverified on hardware.

The native iPhone/iPad path uses Apple's iOS/iPadOS 26 speech analysis APIs and does not connect microphone audio to OpenAI or to Sideleaf's hosting. The account must have accepted the current Terms and recording-law responsibility acknowledgement. Each capture view repeats a passive responsibility reminder, and the user must deliberately select Start and grant microphone and speech access; there is no repeated attestation toggle. Audio buffers are bounded in memory, are not written to an audio file and are not queued or uploaded. Stopping, an interruption, a route loss or leaving the capture UI releases the audio engine.

Final on-device text can be saved with the page and synchronized through the ordinary revision protocol as personal user content. It must not be represented as a server-observed transcript segment, and it does not consume browser cloud-capture allowance. Device/language/model availability is surfaced without a remote fallback. Physical iPhone/iPad microphone, permission, interruption, background and finalization behavior has not yet been verified.

## Transport and trust boundary

```mermaid
sequenceDiagram
  participant Browser
  participant API as Sideleaf API on Vercel
  participant OpenAI
  participant DB as Supabase Postgres
  Browser->>API: Authenticated start, page ID and SDP offer
  API->>DB: Check current Terms, ownership, allowance, supervisor and one-session lease
  API->>OpenAI: Create transcription call with server key
  API->>DB: Save call ID and connection metering start
  API->>Browser: SDP answer and owned session ID
  Browser->>API: Open authenticated transcript event stream
  API->>OpenAI: Attach server WebSocket observer
  API->>Browser: Observer ready
  Browser->>OpenAI: Microphone audio over WebRTC
  OpenAI->>API: Final transcript events
  API->>DB: Deduplicate and persist finalized text
  API->>Browser: Confirmed saved transcript segments
```

`server/openai-capture.ts` creates a transcription-only call at `/v1/realtime/calls` using `gpt-4o-mini-transcribe` and server voice activity detection. `server/capture.ts` attaches to the call over a server-side WebSocket. The browser uses WebRTC for audio and a data channel for interim display. No shared OpenAI key is sent to the browser, and the native on-device path does not call these cloud-capture routes. [OpenAI Realtime transcription](https://developers.openai.com/api/docs/guides/realtime-transcription), [server-side controls](https://developers.openai.com/api/docs/guides/realtime-server-controls).

Only provider-final transcript events observed by the server become saved transcript records. Client text and client plan flags are not accepted as trusted provenance or paid entitlement. The server validates the current account-level legal acceptance and page/session ownership on capture routes. A Terms update blocks new starts, observer attachment and heartbeats; Stop remains available so an active microphone can always be released. Ordinary page writes still reject forged transcript and AI blocks. Saved transcript text is separate from the manual page document.

## Sessions, usage and interruptions

The account row lock serializes start and deletion. The server permits one active assisted session per account, regardless of browser tab, and no more than five connection starts per minute. Free defaults are 120 connected minutes per UTC calendar month and 60 accumulated connected minutes per page/meeting. Paused and resumed sessions on the same page contribute to the same meeting total. Pro uses the server's verified entitlement and removes those product allowance limits; each provider connection still has a bounded deadline and is rolled over.

Metering starts when the provider SDP answer can enable audio, before it is exposed to the client. Connected time includes brief setup and silence. Failed provider creation before a usable call exists does not consume time. Paused time is excluded. Server settlement is transactional, deduplicated and divided at UTC month boundaries. The UI should show the reset instant in the user's locale. Deleting a page does not erase monthly usage.

A starting reservation allows 70 seconds for provider setup, while the provider request has a 45-second timeout. After a usable SDP answer arrives, the server starts metering and replaces that reservation with a 20-second lease for observer attachment. The active server observer renews the lease every 10 seconds, at most 25 seconds ahead and never past the enforced deadline. A browser heartbeat only reads server state; it cannot extend its own allowance. EventBridge Scheduler runs a watchdog function each minute, and it calls the authenticated maintenance route twice, 30 seconds apart. New starts require watchdog health from within the last 90 seconds. Expired sessions are closed oldest first in bounded batches, and incomplete cleanup does not publish a new healthy timestamp. Provider termination failures remain eligible for retry.

`vercel.json` requests a 300-second function duration. The observer intentionally rolls the connection at about 225 seconds, leaving time for finalization and hangup. The browser automatically reconnects when it can safely do so. Audio during reconnection is not buffered for later upload; the UI must disclose this gap. One hosted real-provider rollover passed with new transcript text saved after reconnection. This is a beta rollover strategy, and repeated live rollovers need a real-device test before making long-meeting reliability claims.

Pause and Stop release browser microphone tracks immediately, tell the server to stop metering, commit the last speech turn, drain final text and close the provider call. While capture, finalization, interim text or unconfirmed text remains active, Sideleaf blocks in-app page changes and account/billing exits and requests browser confirmation before reload or tab closure. A Terms update received during that interval is presented after the text reaches a safe state. A lost browser or killed server function relies on lease expiry and maintenance cleanup. This provides a retry path, not a guarantee that an unavailable third-party provider can be terminated instantly.

The observer caps WebSocket messages at 256 KiB, queued selected events at 64, per-segment text at 30,000 characters and predecessor tracking at 1,024 turns per connection. Processing errors stop the stream. Sideleaf does not use MediaRecorder, collect audio files, persist audio buffers, or queue audio offline. Browser-confirmed text that has not yet been confirmed by the server is labeled unconfirmed and can be copied/exported without pretending it is saved transcript.

## Routes and storage

| Route                                      | Purpose                                                     |
| ------------------------------------------ | ----------------------------------------------------------- |
| `POST /api/capture/sessions`               | Check legal acceptance/ownership/allowance and connect      |
| `GET /api/capture/sessions/:id/events`     | Attach the single server observer and stream confirmed text |
| `POST /api/capture/sessions/:id/heartbeat` | Read server lease state                                     |
| `POST /api/capture/sessions/:id/stop`      | Pause, stop or interrupt an owned connection                |
| `POST /api/capture/sessions/stop-all`      | End all active connections owned by the signed-in account   |
| `GET /api/capture/pages/:pageId`           | Read saved transcript segments and session metadata         |
| `GET /api/capture/usage`                   | Read allowance and reset timestamp                          |
| `GET /api/capture/maintenance`             | Secret-authenticated watchdog cleanup                       |

The old `/api/capture/start` placeholder is not the current client contract.

`capture_sessions` stores call/session ownership, state and timing. `meeting_transcripts` stores finalized text with provider item linkage; `(session_id, item_id)` is unique. `capture_usage` stores aggregate monthly milliseconds. `capture_watchdog` stores supervisor freshness. These tables remain in the private `sideleaf` schema with backend-only access and RLS. There are no audio columns or Storage buckets in this flow.

The live panel exports transcript text separately. Full account export includes saved transcripts. Normal page-document exports preserve their existing manual-note behavior. An active session must be stopped before its page can be deleted. Account deletion automatically ends all active capture sessions owned by that account before applying its remaining subscription and billing safeguards. Page deletion removes its transcript/session records; account deletion also removes its aggregate usage after those safeguards pass.

## Secrets and activation

| Server setting             | Purpose                                                             |
| -------------------------- | ------------------------------------------------------------------- |
| `OPENAI_API_KEY`           | OpenAI project/server credential in AWS Secrets Manager             |
| `CAPTURE_CRON_SECRET`      | Maintenance bearer secret generated by the stack in Secrets Manager |
| `CAPTURE_ENABLED`          | Explicit capture enable flag, default false                         |
| `CAPTURE_WATCHDOG_ENABLED` | Explicit supervisor enable flag, default false                      |
| `FREE_MONTHLY_MINUTES`     | Free monthly connected-time allowance, default 120                  |
| `FREE_MEETING_MINUTES`     | Free per-page meeting allowance, default 60                         |

On the configured Windows checkout, `scripts/set-openai-key.cmd` securely prompts for the key and saves it to the stack's provider secret in AWS Secrets Manager. Input is hidden, no secret file is created, and the value is sent with the AWS credentials already configured on that computer. A new deployment is required before running functions use an updated secret. The shared `scripts/set-provider-secret.mjs` accepts a stack name as its second argument. These are server values, never `VITE_*` values or native application settings.

Every deploy applies the repeatable schema migration before updating the web app, so the capture tables exist before code that needs them. `server/aws/watchdog.ts` is the supervisor, scheduled by the stack when `CaptureWatchdogEnabled=true`. It reads the bearer value from the same generated Secrets Manager secret the API reads as `CAPTURE_CRON_SECRET`, so the two cannot drift apart and no credential appears in configuration. The supervisor's role can read that one secret and nothing else; it has no database access.

The deployed provider credential/model access, capture migrations and healthy watchdog were exercised by the successful hosted tests. WebRTC, the server observer, confirmed saved transcript, Pause/Resume, one complete approximately 225-second rollover with new saved text and network-loss cleanup passed against real OpenAI and the previous Supabase database. The exclusively synthetic QA accounts were deleted. These browser tests used a synthetic microphone fixture; they do not establish physical microphone, iOS behavior or repeated long-meeting reliability.

For a new environment, configure the provider credential, apply the migrations, install the authenticated watchdog and verify fresh health before enabling capture. Review that account's provider retention mode against the [audio privacy document](privacy.md). OpenAI Realtime's default abuse-monitoring retention is distinct from Sideleaf's no-saved-audio behavior. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).

The server fails closed when configuration, allowance, ownership or supervision checks do not pass. Manual notes and already saved text remain available. Native on-device transcription remains independent of this cloud service and cannot capture system or remote-call audio. This implementation does not add native cloud capture, speaker attribution, coaching or automatic summaries.
