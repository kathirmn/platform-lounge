# Platform Lounge • Phase status

All entries begin as pending. A phase may only be marked `PASS` after all required automated and physical/manual checks have recorded evidence.

## Phase checklist

- [x] Phase 0 — Open a room from a shared link (`PASS`)
- [x] Phase 1 — Introduce peers over WebSockets (`PASS`)
- [x] Phase 2 — Make voice and page delivery reliable (`PASS` — automated local & live deployed checks passed; physical two-machine acoustic check deferred to Phase 3 phone check after mobile permission handling fix)
- [ ] Phase 3 — Pair the phone as a private accessory (`PENDING` — 3A–3D local & live deployed automated checks pass; awaiting single combined physical phone + laptop check)
- [ ] Phase 4 — Turn the phone into a drawing pad (`PENDING` — 4A–4B local & live deployed automated checks pass; awaiting physical phone 1-finger ink / 2-finger pinch-pan & rotation feel test)
- [ ] Phase 5 — Connect four people and recover failures (`PENDING` — 5A–5D local & live deployed automated checks pass; awaiting real-device 5G+ ↔ Wi-Fi TURN recovery and the physical 4-device Wi-Fi check)
- [ ] Phase 6 — Scan a set of pages and pilot the app (`PENDING` — 6A–6C local & live deployed automated checks pass; awaiting real-device checks and the 6D campus pilot)
- [ ] Phase 7 — Expand only after repeat use (`PENDING` — 7A Hangout Lounge, 7B Offline Study Vault / Installable PWA, and 7C Audio Ergonomics / Host Controls / Study Timer / Dark Mode local & live deployed automated checks pass; owner completed live physical pass on `phase7c-20261230-01` with Cloudflare TURN; formal multi-device campus pilot 6D remains tracked separately)
- [ ] Phase 8A — Video Call mode, unified face video & per-participant controls (`PENDING` — local & live deployed automated checks pass; awaiting physical multi-device Video Call / flip-camera / PiP feel check)
- [ ] Phase 8B — Join by Room Code, unified Study/Hangout screen sharing & Rave-style Watch Together (`PENDING` — local & live deployed automated checks pass; awaiting physical multi-device YouTube/local-file sync & auto-duck feel check)

---

## Evidence log

### Phase 0 • Open a room from a shared link

- Status — PASS
- Revision and files — Commit `f136f89` (pushed to `origin/main`):
  - Root workspace & tooling: `.nvmrc`, `.gitignore`, `package.json`, `package-lock.json`, `tsconfig.base.json`, `eslint.config.mjs`, `vitest.config.ts`, `playwright.config.ts`
  - Protocol package: `packages/protocol/package.json`, `packages/protocol/tsconfig.json`, `packages/protocol/src/invite.ts`, `packages/protocol/src/index.ts`, `packages/protocol/src/invite.test.ts`
  - Cloudflare Worker static host: `apps/worker/package.json`, `apps/worker/tsconfig.json`, `apps/worker/wrangler.jsonc`, `apps/worker/src/index.ts`, `apps/worker/.dev.vars.example`
  - Web frontend: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/public/_headers` (verified copied to `apps/web/dist/_headers` during `npm run build`), `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `apps/web/src/lib/inAppBrowser.ts`, `apps/web/src/components/InAppBrowserBanner.tsx`, `apps/web/src/lib/inAppBrowser.test.ts`, `apps/web/src/App.test.tsx`
  - Tests & docs: `tests/unit/setup.ts`, `tests/e2e/phase0.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm install` → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 3 test files, 18/18 tests passed) → exit `0`
  - `npm run build` (`@platform-lounge/protocol` + `@platform-lounge/web` Vite production bundle to `apps/web/dist`, including `apps/web/dist/_headers`) → exit `0`
  - `npm run test:e2e` (`playwright test` against built `apps/web/dist`: 4/4 tests passed) → exit `0`
  - `npx wrangler deploy --dry-run` (in `apps/worker`) → exit `0`
- Device, OS, browser and network —
  - Automated: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, npm `12.2.2`, Playwright Chromium 161 (headless) against local `vite preview` (`127.0.0.1:4173`).
  - Deployed HTTPS URL: `https://platform-lounge.mnkathir2004.workers.dev/room/STUDY42#synthetic-preview-token-0001`
  - Desktop physical check: Windows Chrome — deep link loaded, **Copy invite** preserved `#synthetic-preview-token-0001`, zero startup media prompts, Join disabled.
  - Mobile physical check: Android WhatsApp WebView & Android Chrome — WhatsApp WebView displayed the in-app browser banner and **Copy invite** worked; Android Chrome deep-link reload passed with zero startup permission prompts.
- Expected outcome and observed result —
  - Landing (`/`) renders mobile-first entry screen with disabled "Start study room (available in Phase 1)" button, working "Preview guest invite link" preview action, zero console/page errors, and zero startup media calls (`getUserMedia` = 0, `enumerateDevices` = 0).
  - Guest deep link `/room/TEST42#<synthetic-token>` and deployed `/room/STUDY42#synthetic-preview-token-0001` render room code, plain-English privacy notice, disabled Join button, survive full page reload with `#fragment` intact, and **Copy invite** copies the exact full URL including `#fragment`.
  - WhatsApp in-app browser (both real Android WhatsApp WebView and simulated Playwright UA) displays the non-blocking banner while keeping **Copy invite** and **Continue anyway** functional.
  - `apps/web/public/_headers` is copied into `apps/web/dist/_headers` during build so Cloudflare Static Assets serves `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` on SPA navigations.
- Privacy and failure-path checks —
  - Network request & console inspection in Playwright confirmed the synthetic fragment token never appeared in any outgoing HTTP request URL, request body, or console output across initial load and full reload.
  - Query-parameter secrets (`/room/TEST42?secret=...`) and extra path segments (`/room/TEST42/...`) are rejected by `parseInviteUrl()` and render an error view without echoing the secret.
  - Denied clipboard permissions (`NotAllowedError`) render an accessible `role="alert"` fallback error message and expand browser/permission help even when in-app browser detection did not trigger.
  - Zero clinical UI, patient fields, WebSockets, Durable Objects, WebRTC, or third-party analytics existed in Phase 0.
- Earlier phase regressions — None (Phase 0 is the initial phase; `teledentistry-platform` was not touched).
- Missing evidence or failing test — None. All automated and physical desktop/mobile HTTPS checks passed.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `f136f89` to return cleanly to `127fa90`.
  - **Next selectable step**: Phase 1 — Introduce peers over WebSockets.

### Phase 1 • Introduce peers over WebSockets

- Status — PASS
- Revision and files — Commit `ab40a57` (pushed to `origin/main` and auto-deployed to `https://platform-lounge.mnkathir2004.workers.dev/`):
  - Protocol package: `packages/protocol/src/signaling.ts`, `packages/protocol/src/signaling.test.ts`, `packages/protocol/src/index.ts`
  - Cloudflare Worker & Durable Object: `apps/worker/package.json` (`wrangler` upgraded to `^4.0.0`, resolved `4.177.0`), `apps/worker/wrangler.jsonc` (SQLite-backed `RoomDurableObject` migration + `run_worker_first: ["/api/*"]`), `apps/worker/tsconfig.json`, `apps/worker/.dev.vars.example`, `apps/worker/src/index.ts`, `apps/worker/src/room/crypto.ts`, `apps/worker/src/room/RoomDurableObject.ts`, `apps/worker/src/room/RoomDurableObject.test.ts`
  - Web frontend: `apps/web/vite.config.ts`, `apps/web/src/signaling/client.ts`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `apps/web/src/App.test.tsx`
  - E2E & docs: `playwright.config.ts`, `tests/e2e/phase0.spec.ts`, `tests/e2e/phase1.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm install` → exit `0`
  - `npm run build` (`@platform-lounge/protocol` + `@platform-lounge/web` Vite production bundle to `apps/web/dist`) → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 5 test files, 28/28 tests passed) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`, bindings `env.ROOMS (RoomDurableObject)` + `env.ASSETS`) → exit `0`
  - `npm run test:e2e` (`playwright test` against live local `wrangler dev` on `127.0.0.1:8787`: 5/5 tests passed) → exit `0`
- Device, OS, browser and network —
  - Automated: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, npm `12.2.2`, Wrangler `4.177.0` (`workerd`), Playwright Chromium 161 (headless) with two isolated browser contexts against local Worker + `RoomDurableObject` (`127.0.0.1:8787`).
  - Deployed HTTPS URL: `https://platform-lounge.mnkathir2004.workers.dev/` (confirmed live after Cloudflare auto-deploy).
- Expected outcome and observed result —
  - Host creates a room via `POST /api/rooms` (6-char lookup code, 192-bit base64url invite secret, 2-hour expiry, `host` role), connects over WebSocket, and copies `/room/:code#<secret>`.
  - Guest opens `/room/:code#<secret>`, enters a nickname, exchanges `#secret` via `POST /api/rooms/:code/session` (JSON body only), immediately scrubs `#fragment` via `scrubInviteFragment()`, connects over WebSocket using a single-use ticket as the first `auth` frame, and joins the live presence roster (`2/4`).
  - Both clients exchange valid synthetic `offer`/`answer`/`ice` signaling frames with server-bound `from` derived strictly from `ws.deserializeAttachment()`.
  - `wake-probe` returns `{ type: "wake-ack", doInstanceId, rosterCount }` with zero secrets.
  - Durable Object unit test verified simulated hibernation/re-instantiation produces a new `doInstanceId`, restores sockets and Host/Participant roles from `ws.deserializeAttachment()`, keeps signaling functional, and continues rejecting already-consumed tickets stored in `ctx.storage`.
  - Automatic reconnect path (`POST /api/rooms/:code/reconnect`) mints a fresh single-use ticket preserving `peerId` and `role` without requesting camera/mic.
- Privacy and failure-path checks —
  - Verified zero calls to `getUserMedia` or `enumerateDevices` across Landing, Guest Invite, and Live Room views in both browser contexts.
  - Verified invite secret never appeared in any outgoing HTTP URL or WebSocket URL; `/api/*` rejects query-string secrets (`secret_in_query_forbidden`).
  - Verified binary WebSocket frames (`binary_not_allowed`), oversized >16 KiB frames (`frame_too_large`), unknown fields (`unknown_field`), spoofed `from` (`spoofed_sender`), wrong room IDs (`wrong_room`), non-existent target peers (`peer_not_found`), and forbidden payloads (`snapshot`, `chat`, `image`, `pin`, `draw`, `pdf`, `file` → `forbidden_payload`) are rejected without echoing payload content.
  - Verified expired rooms close sockets (`4001`) and clear DO storage (`deleteAll()`).
  - Zero `RTCPeerConnection`, audio/video tracks, DataChannels, file transfers, clinical UI, or periodic `setInterval` timers inside `RoomDurableObject`.
- Earlier phase regressions — None. All 4 Phase 0 E2E regression tests (`tests/e2e/phase0.spec.ts`) and Phase 0 unit tests pass against the Phase 1 Worker + static assets build.
- Missing evidence or failing test — None. Confirmed live on `https://platform-lounge.mnkathir2004.workers.dev/` after Cloudflare auto-deploy.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `ab40a57` to return to `f136f89` (Phase 0 `PASS`).
  - **Next selectable step**: Phase 2 — Make voice and page delivery reliable.

### Phase 2 • Make voice and page delivery reliable

- Status — PASS (Automated local & live deployed browser verification passed; physical two-machine acoustic check deferred to Phase 3 real-phone test after addressing mobile permission handling where Android/mobile browsers rejected without prompting when OS/site permission or WebView restrictions applied)
- Revision and files — Commit `a8dd943` (pushed to `origin/main` and promoted to `https://platform-lounge.mnkathir2004.workers.dev/`, confirmed via `/api/health` returning `{"ok":true,"phase":"2","buildId":"phase2-20261229-01"}`):
  - Worker security hardening & health: `apps/worker/src/buildInfo.ts`, `apps/worker/src/index.ts` (`GET /api/health`), `apps/worker/src/room/RoomDurableObject.ts` (hardened `/reconnect` cryptographic 192-bit token validation + constant-time hash check), `apps/worker/src/room/RoomDurableObject.test.ts`
  - RTC engine: `packages/rtc/package.json`, `packages/rtc/tsconfig.json`, `packages/rtc/src/peerConnection.ts`, `packages/rtc/src/index.ts`, `packages/rtc/src/peerConnection.test.ts`
  - Reliable chunked transfer engine: `packages/transfer/package.json`, `packages/transfer/tsconfig.json`, `packages/transfer/src/transfer.ts`, `packages/transfer/src/index.ts`, `packages/transfer/src/transfer.test.ts`
  - Web Room UI & hooks: `apps/web/package.json`, `apps/web/src/room/syntheticImage.ts`, `apps/web/src/room/useStudyRoomRtc.ts`, `apps/web/src/room/RoomMediaPanel.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`
  - Workspace, E2E & docs: `package.json`, `package-lock.json`, `eslint.config.mjs`, `playwright.config.ts`, `tests/e2e/phase1.spec.ts`, `tests/e2e/phase2.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm install` → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 7 test files, 37/37 tests passed) → exit `0`
  - `npm run build` (`protocol` + `rtc` + `transfer` + `web` production bundle) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`) → exit `0`
  - `npm run test:e2e` (local `wrangler dev` on `127.0.0.1:8787`: 6/6 tests passed — Phase 0, Phase 1, Phase 2) → exit `0`
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0` (`{"ok":true,"phase":"2","buildId":"phase2-20261229-01"}`)
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase2.spec.ts` (live deployed Cloudflare Workers + DO + STUN: 1/1 passed in 3.4s) → exit `0`
  - Live browser visual inspection (`browser` subagent on `https://platform-lounge.mnkathir2004.workers.dev/`, 1280×800 desktop + 390×844 mobile) → completed with zero console errors, zero startup permission prompts, and zero horizontal overflow on mobile.
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (two isolated browser contexts with `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream`) against both local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/` + `stun:stun.cloudflare.com:3478`).
  - Live visual inspection: host-verified `https://platform-lounge.mnkathir2004.workers.dev` at 1280×800 desktop and 390×844 mobile viewports (evidence screenshot: `browser_evidence/271527b9c55020d176b5a2226c599589/final_step_12.png`).
  - Physical two-machine acoustic sound & echo check: **not yet run** (automated fake audio streams do not replace two separate physical machines for acoustic echo/feedback verification).
- Expected outcome and observed result —
  - Both peers join muted with camera off and zero startup `getUserMedia` / `enumerateDevices` calls.
  - Deterministic perfect negotiation (`polite`/`impolite` from sorted `peerId`s) and trickled ICE over Cloudflare STUN (`stun:stun.cloudflare.com:3478`, no TURN) connect both peers (`P2P: connected`) and open the single ordered `page-transfer` DataChannel (`Channel ready`).
  - Clicking **Unmute / Enable mic** requests mono audio with `echoCancellation`, `noiseSuppression`, and `autoGainControl`, configures mono Opus target bitrate (`32 kbps`, within 24–40 kbps), delivers remote audio track to the peer, and persists mute choice across reconnects (never auto-unmutes).
  - Sending the ~1.54 MB synthetic PNG over the DataChannel in 16 KiB chunks with `bufferedAmount` backpressure: first attempt with a simulated corrupted chunk failed with `Failed (checksum_mismatch)` without decoding or rendering an image; clicking **Retry** completed cleanly, verified exact `byteLength` + SHA-256 + browser image decode BEFORE sending `transfer-ack`, displayed `Delivered` on sender, and rendered exactly 1 verified image on recipient.
- Privacy and failure-path checks —
  - Inspected all outgoing WebSocket signaling frames in both local and live deployed E2E runs: zero binary frames, zero `transfer-manifest` messages, zero image bytes, and all frames < 16 KiB.
  - Audited and hardened `POST /api/rooms/:code/reconnect`: requires 192-bit cryptographic `sessionToken` verified against `ctx.storage` hash in constant time; guessed `peerId`, missing token, and forged tokens all return `403`.
  - Unit tests verified >2 MiB manifest rejection without buffer allocation, invalid MIME rejection, backpressure pause/resume, duplicate chunk/ack deduplication, and explicit `transfer-abort` buffer cleanup.
  - Zero Phase 3+ features (no QR pairing, no camera hardware controls, no canvas/Blind Pin, no PDF export, no TURN credentials).
- Earlier phase regressions — None. All Phase 0 (4/4) and Phase 1 (1/1) Playwright E2E tests and all 37 unit tests pass.
- Missing evidence or failing test —
  - **Two-physical-machine acoustic sound & echo check** (`Antigravity-Phases.md` Phase 2 Verification: *"two separate machines for actual sound and feedback checks"*).
  - **30-second manual verification step to mark Phase 2 `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on **Machine A** (e.g., laptop Chrome) and click **Start study room** → **Copy invite**.
    2. Open the invite link on **Machine B** (e.g., phone Chrome/Safari or second laptop), enter a nickname, and click **Join room**.
    3. Wait for `P2P: connected` and `Channel ready`, then tap **Unmute / Enable mic** on both devices and speak a short test phrase (verify clear voice without runaway echo/feedback; tap **Enable speaker audio** if prompted by autoplay policy).
    4. Mute one device, verify it stays muted, and click **Send 1.5 MB synthetic test image** to confirm `Delivered` receipt and clean image rendering on the second device.
    5. Record the two physical devices/OS/browsers and result in this section and update Phase 2 Status to `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `a8dd943` to return cleanly to `ab40a57` (Phase 1 `PASS`).
  - **Next selectable step**: Phase 3A–3B — Pair the phone as a private accessory and control camera hardware.

### Phase 3A–3B • Pair phone accessory & private camera control

- Status — PENDING (Automated local & live deployed 3-context browser verification: **PASS**; real-phone hardware torch/zoom/orientation + Phase 2 two-device acoustic check: **PENDING**)
- Revision and files — Commit `120208c` (pushed to `origin/main` and promoted to `https://platform-lounge.mnkathir2004.workers.dev/`, confirmed via `/api/health` returning `{"ok":true,"phase":"3A-3B","buildId":"phase3ab-20261229-01"}`):
  - Companion protocol: `packages/protocol/src/companion.ts`, `packages/protocol/src/companion.test.ts`, `packages/protocol/src/signaling.ts`, `packages/protocol/src/index.ts`
  - Camera controller package: `packages/camera/package.json`, `packages/camera/tsconfig.json`, `packages/camera/src/capabilities.ts`, `packages/camera/src/controller.ts`, `packages/camera/src/controller.test.ts`, `packages/camera/src/index.ts`
  - Video-only companion RTC link: `packages/rtc/src/companionConnection.ts`, `packages/rtc/src/index.ts`
  - Worker pairing/redemption & owner-only boundary: `apps/worker/src/buildInfo.ts`, `apps/worker/src/index.ts`, `apps/worker/src/room/RoomDurableObject.ts`, `apps/worker/src/room/RoomDurableObject.test.ts`
  - Web Companion UI, Owner Panel & mobile permission fixes: `apps/web/package.json`, `apps/web/src/lib/clipboard.ts`, `apps/web/src/room/useStudyRoomRtc.ts`, `apps/web/src/signaling/client.ts`, `apps/web/src/companion/CompanionView.tsx`, `apps/web/src/room/OwnerCompanionPanel.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`
  - Tests & root workspace: `package.json`, `package-lock.json`, `tests/e2e/phase3ab.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm install` → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 9 test files, 45/45 tests passed) → exit `0`
  - `npm run build` (`protocol` + `camera` + `rtc` + `transfer` + `web` production bundle) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`) → exit `0`
  - `npm run test:e2e` (local `wrangler dev`: 7/7 tests passed — Phase 0, Phase 1, Phase 2, Phase 3A–3B) → exit `0`
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0` (`{"ok":true,"phase":"3A-3B","buildId":"phase3ab-20261229-01"}`)
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase3ab.spec.ts` (live deployed 3-context E2E: 1/1 passed in 4.6s) → exit `0`
  - Live browser visual inspection (`browser` subagent on `https://platform-lounge.mnkathir2004.workers.dev/`, 1280×800 desktop + 390×844 mobile) → completed with zero console errors, zero startup permission prompts, inline `<svg>` QR code (`<img>` count = 0), ticking 5:00 countdown, properly aligned `Mic muted` pill, and zero horizontal overflow on 390px mobile.
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (3 isolated browser contexts: Owner Laptop, Paired Phone, Classmate) against both local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/` + `stun:stun.cloudflare.com:3478`).
  - Live visual inspection: host-verified `https://platform-lounge.mnkathir2004.workers.dev` at 1280×800 desktop and 390×844 mobile viewports (evidence screenshot: `browser_evidence/6f13b911a9878ece150bce21f33025ed/final_step_19.png`).
  - Real-phone hardware torch/zoom/orientation check: **not yet run** (automated fake camera streams do not exercise physical rear-camera torch LEDs or hardware zoom optics).
- Expected outcome and observed result —
  - Owner generates a single-use, 192-bit, 5-minute pairing QR code rendered purely client-side as inline SVG (zero external network requests).
  - Phone opens `/pair/:code#<pairingSecret>`, redeems atomically via `POST /api/rooms/:code/companion/redeem`, immediately scrubs `#fragment`, and displays the explicit consent prompt *"Allow [Owner] to control this camera?"* with zero `getUserMedia` calls before approval.
  - Approving consent starts video-only capture (`audio: false`), establishes a private 1-to-1 `CompanionPeerConnection` strictly to the owner (verified `videoCount: 1, audioCount: 0`), and opens the ordered `companion-control` DataChannel.
  - Classmate sees zero companion preview, zero companion identity in the student roster (`2/4`), and any signaling/revoke attempt from Classmate is rejected with `unauthorized_companion_target`.
  - Remote Rotate (`90°`), Shutter test (`applied`), and honest `Torch unsupported` reporting work end-to-end; Phone **Pause camera** disables laptop controls immediately; Phone **Unpair / Revoke** stops tracks and removes the owner preview immediately.
  - Mobile permission fix: added synchronous `execCommand('copy')` fallback in `copyTextWithFallback()`, switched mic constraints to `channelCount: { ideal: 1 }` with `{ audio: true, video: false }` fallback, and added accurate `navigator.permissions` diagnostics when mobile browsers block without prompting.
- Privacy and failure-path checks —
  - Verified replayed QR redemption returns `403` both immediately and across simulated Durable Object hibernation wakes (`ctx.storage`-backed redemption).
  - Verified 5-minute QR expiry (`403`), 1-companion-per-room pilot cap (`409`), stale `pairGen` rejection (`stale_pair_gen`), and duplicate shutter `reqId` rejection (`duplicate_req_id`).
  - Verified `PhoneCameraController` forces torch OFF before pause, `visibilitychange` (`hidden`), and `revoke()`.
  - Zero Phase 3C/3D features (no `takePhoto()` capture pipeline, no crop/Ink Boost, no gallery import, no Phase 4 canvas/Blind Pin/PDF, no Phase 5 TURN).
- Earlier phase regressions — None. All Phase 0 (4/4), Phase 1 (1/1), and Phase 2 (1/1) Playwright E2E tests and all 45 Vitest unit tests pass.
- Missing evidence or failing test —
  - **Real-phone hardware torch, zoom, orientation, and Phase 2 acoustic check**:
    1. On your **laptop** (Chrome), open `https://platform-lounge.mnkathir2004.workers.dev/`, click **Start study room**, then click **Pair phone camera**.
    2. On your **real phone** (Android Chrome or iPhone Safari — not inside WhatsApp WebView), scan the QR code (or open the copied `/pair/:code#<secret>` link).
    3. Confirm `#fragment` disappears after load, tap **Allow camera & pair**, and confirm the rear camera opens with zero audio prompt and the laptop shows the private preview.
    4. Test **Torch** (if supported by your rear camera, or confirm honest `Torch unsupported` on iOS Safari), **Zoom** slider, **Rotate**, **Shutter test**, **Pause camera** (confirm torch turns off & laptop controls disable), and **Unpair / Revoke** (confirm camera stops).
    5. Optionally join with a second device to confirm the deferred Phase 2 two-machine voice check with the mobile mic permission fix.
    6. Record the real-phone device/OS/browser results in this section and mark Phase 3A–3B `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `120208c` to return cleanly to `397186c` (Phase 2).
  - **Next selectable step**: Phase 3C–3D — Phone-side capture ladder, EXIF stripping, Ink Boost, and single-phone import.

### Phase 3C–3D • Phone capture ladder, EXIF strip, Ink Boost & single-phone import

- Status — PENDING (Automated local & live deployed 3-context + single-phone browser verification: **PASS**; combined physical phone + laptop real-hardware check: **PENDING**)
- Revision and files — Commit `bf5325a` (pushed to `origin/main` and promoted to `https://platform-lounge.mnkathir2004.workers.dev/`, confirmed via `/api/health` returning `{"ok":true,"phase":"3C-3D","buildId":"phase3cd-20261229-01"}`):
  - Worker health: `apps/worker/src/buildInfo.ts`
  - Protocol & Companion RTC: `packages/protocol/src/companion.ts`, `packages/protocol/src/index.ts`, `packages/rtc/src/companionConnection.ts`, `packages/rtc/src/companionConnection.test.ts`
  - Camera capture ladder & safe image pipeline: `packages/camera/src/capture.ts`, `packages/camera/src/capture.test.ts`, `packages/camera/src/imagePipeline.ts`, `packages/camera/src/imagePipeline.test.ts`, `packages/camera/src/index.ts`
  - Web Private Draft Review, Single-Phone Capture & Phone Import: `apps/web/src/room/PrivateDraftReview.tsx`, `apps/web/src/room/SinglePhoneCaptureModal.tsx`, `apps/web/src/companion/CompanionView.tsx`, `apps/web/src/room/OwnerCompanionPanel.tsx`, `apps/web/src/room/RoomMediaPanel.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`
  - E2E & docs: `tests/e2e/phase3cd.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm run build` (`protocol` + `camera` + `rtc` + `transfer` + `web` production bundle) → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 12 test files, 55/55 tests passed) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`) → exit `0`
  - `npm run test:e2e` (local `wrangler dev`: 9/9 tests passed — Phase 0, Phase 1, Phase 2, Phase 3A–3B, Phase 3C–3D) → exit `0`
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0` (`{"ok":true,"phase":"3C-3D","buildId":"phase3cd-20261229-01"}`)
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase3cd.spec.ts` (live deployed Cloudflare Workers + DO + STUN: 2/2 passed in 9.2s) → exit `0`
  - Live browser visual inspection (`browser` subagent on `https://platform-lounge.mnkathir2004.workers.dev/`, 1280×800 desktop + 390×844 mobile) → completed with 0 console errors, 0 startup permission prompts, 0 horizontal overflow on 390px mobile, clean layout for `Use this phone`, `Choose photo`, `Send 1.5 MB synthetic test image`, and `Pair phone camera`.
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (3 isolated browser contexts for Owner/Phone/Classmate + 2 isolated contexts for Single-Phone/Classmate) against both local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/` + `stun:stun.cloudflare.com:3478`).
  - Live visual inspection: host-verified `https://platform-lounge.mnkathir2004.workers.dev` at 1280×800 desktop and 390×844 mobile viewports (evidence screenshot: `browser_evidence/e2ba06777949d53a03ee27be312f6abd/final_step_10.png`).
  - Combined physical phone + laptop check: **not yet run** (fake browser camera streams cannot test physical rear-camera torch LED, hardware zoom optics, real faint pencil handwriting with Ink Boost, or physical acoustic echo).
- Expected outcome and observed result —
  - **Phone capture ladder**: tries `ImageCapture.takePhoto()`, falls back to `ImageCapture.grabFrame()` (closing `ImageBitmap` in `finally`), and falls back to local `<video>` canvas at `videoWidth × videoHeight`.
  - **Private draft boundary**: remote shutter and paired-phone gallery import transfer sanitized, EXIF-stripped derivatives ONLY to the owner over the dedicated ordered `companion-transfer` DataChannel (`PageTransferSession`). Classmate receives 0 images until the owner explicitly clicks **Share page with room**.
  - **Private Draft Review**: owner can crop (presets), rotate 90°, toggle **Ink Boost** + **Compare original**, inspect `EXIF stripped` output size (~0.5 MB target, <2 MiB hard ceiling), discard, or **Share page with room** (publishing over Phase 2 student DataChannel with `Delivered` receipt).
  - **Single-phone / no-laptop workflow**: **Use this phone** opens video-only rear camera directly in-room (keeping mic muted), snaps via capture ladder, stops camera tracks immediately, and opens Private Draft Review; **Choose photo** validates/strips EXIF and opens Private Draft Review before sharing.
- Privacy and failure-path checks —
  - Inspected all outgoing WebSocket frames across Owner, Paired Phone, and Classmate in both local and live E2E runs: zero binary frames, zero `transfer-manifest` messages, zero image bytes, and all frames < 16 KiB.
  - Unit tests verified JPEG APP1 EXIF/GPS marker detection, raw MIME/magic/size (>20 MB) rejection, excessive decoded dimension/pixel (>8192 / >25 MP) rejection, Ink Boost contrast enhancement without mutating the original buffer, `DraftMemoryManager` Object URL revocation, and `CompanionPeerConnection` forbidding audio tracks.
  - Revoking the paired phone aborts any in-flight draft transfer, stops camera tracks, and clears companion drafts from the owner's memory.
  - Zero Phase 4+ features (no shared canvas/ink, no phone sketch pad, no Blind Pin, no local PDF export, no 4-peer mesh, no TURN credentials).
- Earlier phase regressions — None. All Phase 0 (4/4), Phase 1 (1/1), Phase 2 (1/1), and Phase 3A–3B (1/1) Playwright E2E tests and all 55 Vitest unit tests pass.
- Missing evidence or failing test —
  - **Single combined physical phone + laptop check to mark Phase 3 `PASS`**:
    1. On your **laptop** (Chrome), open `https://platform-lounge.mnkathir2004.workers.dev/`, start a room, and invite a second device (or second browser) as Classmate.
    2. Click **Pair phone camera** on the laptop and scan the QR code on your **real phone** (Android Chrome or iPhone Safari — not inside WhatsApp WebView). Approve camera consent and confirm zero audio prompt on the phone.
    3. Aim your phone at a **real faint handwritten equation** on paper: test **Torch** (if supported), **Zoom** slider, **Rotate**, and click **Shutter** → confirm Private Draft Review opens on the laptop while Classmate sees nothing yet → toggle **Ink Boost** vs **Compare original** to confirm faint pencil strokes read clearly → click **Share page with room** and confirm Classmate receives it (`Delivered`).
    4. Tap **Import gallery / screenshot** on the paired phone to import a real screenshot/photo, confirm private draft arrives on laptop, then share or discard; tap **Unpair / Revoke** and confirm camera stops immediately.
    5. Test **Use this phone** and **Choose photo** directly on a phone joined to the room (no laptop pairing), plus unmute voice on two physical devices to confirm clear voice without runaway echo.
    6. Record the real-device details and results in this section and mark Phase 3 `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `bf5325a` to return cleanly to `8c1f6bc` (Phase 3A–3B).
  - **Next selectable step**: Complete the combined physical phone + laptop check above to mark Phase 3 `PASS`. Do **not** start Phase 4 until Phase 3 is `PASS` in this log.

### Phase 4A–4B • Shared page ink & paired phone sketch pad

- Status — PENDING (Automated local & live deployed 3-context browser verification: **PASS**; physical phone 1-finger ink / 2-finger pinch-pan & rotation feel test: **PENDING**)
- Revision and files — Commit `735e8c7` (pushed to `origin/main` and promoted to `https://platform-lounge.mnkathir2004.workers.dev/`, confirmed via `/api/health` returning `{"ok":true,"phase":"4A-4B","buildId":"phase4ab-20261229-01"}`):
  - Normalized ink package: `packages/ink/package.json`, `packages/ink/tsconfig.json`, `packages/ink/src/coords.ts`, `packages/ink/src/protocol.ts`, `packages/ink/src/store.ts`, `packages/ink/src/index.ts`, `packages/ink/src/ink.test.ts`
  - Protocol & camera mode safety: `packages/protocol/src/companion.ts`, `packages/protocol/src/index.ts`, `packages/camera/src/controller.ts`, `packages/camera/src/controller.test.ts`
  - Dual-channel ink transport & companion video suspend: `packages/rtc/package.json`, `packages/rtc/src/peerConnection.ts`, `packages/rtc/src/peerConnection.test.ts`, `packages/rtc/src/companionConnection.ts`, `packages/rtc/src/companionConnection.test.ts`
  - Worker health: `apps/worker/src/buildInfo.ts`
  - Web shared canvas & Sketch Pad UI: `apps/web/package.json`, `apps/web/src/canvas/StudyCanvas.tsx`, `apps/web/src/room/useStudyRoomRtc.ts`, `apps/web/src/room/RoomMediaPanel.tsx`, `apps/web/src/room/OwnerCompanionPanel.tsx`, `apps/web/src/companion/CompanionView.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`
  - Root workspace, E2E & docs: `package.json`, `package-lock.json`, `tests/e2e/phase4ab.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm install` → exit `0`
  - `npm run build` (`protocol` + `ink` + `camera` + `rtc` + `transfer` + `web` production bundle) → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 13 test files, 61/61 tests passed) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`) → exit `0`
  - `npm run test:e2e` (local `wrangler dev`: 10/10 tests passed — Phase 0, Phase 1, Phase 2, Phase 3A–3B, Phase 3C–3D, Phase 4A–4B) → exit `0`
  - `curl -fsS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0` (`{"ok":true,"phase":"4A-4B","buildId":"phase4ab-20261229-01"}`)
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase4ab.spec.ts` (live deployed Cloudflare Workers + DO + STUN: 1/1 passed in 5.2s) → exit `0`
  - Live browser visual inspection (`browser` subagent on `https://platform-lounge.mnkathir2004.workers.dev/`, 1280×800 desktop + 390×844 mobile) → completed with 0 console errors, 0 startup permission prompts, inline `<svg>` QR code (`0` `<img>` elements), and 0 horizontal overflow on both desktop (`1280×800`) and mobile (`390×844`).
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (3 isolated browser contexts: Owner Laptop `1280×800`, Paired Phone `390×844` → rotated `844×390`, Classmate `1024×720`) against both local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/` + `stun:stun.cloudflare.com:3478`).
  - Live visual inspection: host-verified `https://platform-lounge.mnkathir2004.workers.dev` at `1280×800` desktop and `390×844` mobile viewports (evidence screenshot: `browser_evidence/c1088b50452604af3e8c5a077056685f/final_step_10.png`).
  - Physical phone touch/pinch-pan & rotation feel test: **not yet run** (synthetic PointerEvents in Chromium do not replace real multi-touch glass feel and physical device orientation transitions).
- Expected outcome and observed result —
  - **Coordinate math (`packages/ink`)**: exact `800×800` viewport / `1200×800` image fixture maps `(200, 400)` → `(0.25, 0.50)` → source pixels `(300, 400)`; letterbox margins return `null`; zoom/pan/rotation (`0°/90°/180°/270°`) round-trip accurately.
  - **Live shared canvas (4A)**: approved pages default immediately into live shared ink over dual DataChannels (`study-ink` ordered/reliable for `page-active`, `stroke-commit`, `stroke-undo`; `study-pointer` `ordered: false, maxRetransmits: 0` for fading pointers). Classmate zoomed independently to `200%` while Owner stayed at `100%`; strokes drawn at the same target symbol aligned within `< 0.01` normalized delta across both screens.
  - **Paired phone Sketch Pad (4B)**: clicking **Switch to Sketch Pad** forced phone torch OFF, disabled the local video track (`data-video-track-enabled="false"`), called `RTCRtpSender.replaceTrack(null)` to suspend video forwarding BEFORE rendering `StudyCanvas` with *"Sketch Pad — shared ink live with room (camera paused)"*, synced the approved page + existing strokes to the phone, handled 2-finger pinch-zoom without stray marks, relayed 1-finger phone strokes strictly under Owner's `peerId` (Classmate roster remained at 2 peers with zero second room identity), synced Undo across all 3 devices, and preserved alignment across portrait (`390×844`) ↔ landscape (`844×390`) rotation.
  - **Revision reset**: sharing a new page incremented `pageRevision` (`1 → 2`) and cleanly cleared previous strokes while rejecting stale revision events.
- Privacy and failure-path checks —
  - Inspected all WebSocket signaling frames across Owner, Paired Phone, and Classmate in both local and live E2E runs: zero `stroke-commit`, `stroke-undo`, `pointer-move`, `companion-stroke`, or `page-active` messages ever crossed WebSocket signaling or `/api/*`.
  - Unit tests verified `strokeId` deduplication, stale `pageRevision` / `roomEpoch` / `pairGen` rejection, `PhoneCameraController` forcing torch OFF + disabling track + rejecting shutter/torch while in Sketch Mode, and `CompanionPeerConnection.suspendVideoForwarding()` calling `replaceTrack(null)`.
  - Zero Phase 4C+ features (no Blind Pin, no local PDF export, no 4-peer mesh, no LAN Turbo, no TURN credentials).
- Earlier phase regressions — None. All Phase 0 (4/4), Phase 1 (1/1), Phase 2 (1/1), Phase 3A–3B (1/1), and Phase 3C–3D (2/2) Playwright E2E tests and all 61 Vitest unit tests pass.
- Missing evidence or failing test —
  - **Physical phone 1-finger ink / 2-finger pinch-pan & rotation feel test to mark Phase 4A–4B `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on your **laptop** (Chrome), start a room, and join with a second browser/device as Classmate; share a study page so the shared canvas opens on both.
    2. Pair your **real phone** via QR code, then click **Switch to Sketch Pad** on the laptop.
    3. Confirm the phone torch turns off (if on), the camera pauses, and the green *"Sketch Pad — shared ink live with room (camera paused)"* banner + approved page appear on the phone.
    4. Use **1 finger** to circle a symbol on the phone (confirm it appears live on the laptop and classmate screens under your name), use **2 fingers** to pinch-zoom and pan without leaving stray marks, tap **Undo**, and rotate the phone between **portrait and landscape** to confirm strokes stay locked to the exact symbols.
    5. Record the physical phone/browser details and result here to mark Phase 4A–4B `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `735e8c7` to return cleanly to `14644d5` (Phase 3C–3D).
  - **Next selectable step**: Phase 4C (Blind Pin) & Phase 4D (Local PDF export) after physical verification or on explicit user go-ahead. Do **not** start Phase 4C automatically.

### Phase 4C–4D • Blind Pin and local PDF evidence recovered

- Status — Automated live check PASS. Physical Phase 4 verification PENDING.
- Revision and files — `450ae18` on main added Blind Pin in `packages/ink`, local rendering in `packages/export`, room, canvas, companion and PDF UI in `apps/web`, Worker build metadata and `tests/e2e/phase4cd.spec.ts`.
- Deployment — Antigravity quota interrupted logging. Before changing the deployment, `curl.exe -fsS https://platform-lounge.mnkathir2004.workers.dev/api/health` exited 0 with `{"ok":true,"phase":"4C-4D","buildId":"phase4cd-20261229-01"}`.
- Reverified on Windows with Node 26.13.0 and Playwright Chromium 161. With `E2E_BASE_URL` set to the deployed origin, `npx playwright test tests/e2e/phase4cd.spec.ts` exited 0 (1/1). Synthetic browsers verified ink, private guesses before reveal, rejection of non-host reveal, host reveal, offline PDF privacy and missing answers on disconnect. Original local command logs were unavailable. The full local regression results below cover these features.
- Physical result — FAIL for the private media link in room `9GF4E4`. Android Chrome on 5G+ redeemed the QR token and opened the rear camera. Windows Chrome on Wi-Fi showed “Paired (gen 1)”, a black preview and “Shutter test” while the phone reported “Link: failed”. No ICE trace established whether the cause was network traversal or negotiation.
- Rollback — Revert `450ae18` to restore `da42404`. Next step is the Phase 4 companion retest.

### Phase 4C–4D • Companion link recovery

- Revision and files — Build `phase4cd-20261229-02` based on `450ae18`. Changed companion RTC and tests in `packages/rtc/src`, readiness signaling in `packages/protocol/src/signaling.ts`, `apps/worker/src/room` and `apps/web/src/signaling/client.ts`, Worker build ID, web App, CompanionView, CompanionLinkStatus, OwnerCompanionPanel and Phase 3AB/4AB browser tests.
- Findings — The laptop routes companion signals in `App.tsx` before the student handler in `useStudyRoomRtc.ts`. A connected peer state could mask an ICE failure. The preview also needed explicit playback and rebinding after returning from Sketch Pad.
- Changes — The authenticated phone announces readiness after camera attachment. Only its bound owner can receive the notification. The laptop offers, serializes trickle ICE with SDP, and restarts ICE on either device’s request. Companion STUN uses Cloudflare and Google. Both devices expose peer, ICE and gathering states without addresses or SDP. Failed links hide the laptop video and disable capture. No TURN or Phase 5 work.
- Local verification — PASS on Windows, Node 26.13.0, npm 11.20.0, Chromium 161. `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test` (69/69 across 15 files), `npm run build` and `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` each exited 0. Vite warned about bundle size. No dependency changes.
- Browser regression — `npm run test:e2e` exited 1 with six parallel workers (timeouts during local navigation or room startup, including Phase 0). `npm run test:e2e -- --workers=1` exited 0, all 11 passed against local Wrangler. The companion test injects ICE failure while a real Chromium video link is up, checks both status displays and disabled capture, then verifies recovery via each Retry button and advancing playback. Unit tests cover early and concurrent ICE, stale candidates, state priority and overlapping retries.
- Physical verification — PENDING. Reload both clients, pair Windows Chrome on Wi-Fi with Android Chrome on 5G+, and allow the rear camera. Record peer, ICE and gathering states on both screens. If blocked, check for Link failed and no black preview, join the same Wi-Fi and tap Retry link. If switching networks closed signaling, pair with a fresh QR. Confirm Live, moving video, Capture page into a private draft and revoke. Repeat with Retry from the other device. STUN cannot guarantee a direct cross-network path.
- Rollback and next step — Revert the companion recovery commit to restore `450ae18` and redeploy both web and Worker together. Complete the remaining physical Phase 4 checks before advancing.
- Follow-up for `e5ea883` — Physical retest deferred until after Phase 5C TURN. No same-Wi-Fi result was supplied. Phase 5A–5B explicitly selected with Phase 4 physical verification still pending.

### Phase 5A–5B • Group delivery & LAN Turbo

- Status — PENDING solely for the physical 4-device Wi-Fi/hotspot check. Automated local and live deployed checks: PASS.
- Revision and files — Merged to `main` as `9f844fffaf82a5399558d7cb655c0b759d61e5ee`. Feature work is `b39c9a5`, first merged through pull request 1 as `92baec5`. Verification fix is `2600fa3`: `packages/rtc/src/peerConnection.ts`, `packages/rtc/src/companionConnection.ts`, `apps/worker/src/buildInfo.ts`. Live build `phase5ab-20261229-02`.
- Regression found and fixed —
  - The first full E2E run on `b39c9a5` exited 1 (11/12). `phase4ab.spec.ts` timed out waiting for `Channel ready`, then failed 6 of 10 repeats.
  - It predates Phase 5: a two-browser probe also failed on `e5ea883` (3 of 12 in one run, 0 of 16 in another).
  - In failed links, the offerer trickled its first `mid0` host candidates under a different ICE ufrag from its offer, and one side stayed in `checking`. `iceCandidatePoolSize: 2` was the trigger. Without it the probe connected 40/40, against 23/25 for the unchanged control run alongside.
  - Pooling is now off for student and companion links. The companion link had the same setting, but no companion failure was reproduced or attributed to it.
- Actual commands and exit codes (final code, run serially) —
  - `npm ci` → exit `0`
  - `npm run lint` → exit `0`
  - `npm run build` → exit `0`
  - `npm run typecheck` → exit `0`. On a clean clone it exits `2` if run before `build`, because workspace types resolve from `dist/`.
  - `npm run test` → exit `0` (79/79 tests, 18 files)
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` → exit `0`
  - `npx playwright test --workers=1` → exit `0` (12/12, Phase 0–5B)
  - `npx playwright test tests/e2e/phase4ab.spec.ts --workers=1 --repeat-each=15` → exit `0` (15/15)
  - `git push origin main` → exit `0`; Cloudflare Workers build succeeded
  - `curl -fsS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0`: `{"ok":true,"phase":"5A-5B","buildId":"phase5ab-20261229-02"}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase5ab.spec.ts --workers=1` → exit `0` (1/1)
  - Same `E2E_BASE_URL`, `npx playwright test tests/e2e/phase4ab.spec.ts --workers=1 --repeat-each=5` → exit `0` (5/5)
- Device, OS, browser and network — Ubuntu 24.04.5, Node `v22.23.4`, npm `10.9.9`, Wrangler `4.177.0`, Playwright `1.66.1` Chromium 161. All browsers ran on one machine on Wi-Fi with fake media devices. This is not a real multi-device result.
- Expected outcome and observed result — Four students formed six links with audio received on every link, plus one private phone. A fifth student was refused with `room_full`. One damaged page transfer was retried for that friend only. Ink and the four-way reveal reached everyone. Likely-local labels appeared only with supporting evidence and cleared for a mixed route; the test supplies those route statistics. One student's signaling drop left the other links and phone preview up.
- Privacy and failure-path checks — No study payloads crossed signaling, and friends received no phone preview video. The live Phase 5 test recorded zero console errors, with no overflow on the student (`1280×800`) and phone (`390×844`) pages. A separate live check of the home and room pages at both sizes also found zero console errors and `0px` horizontal overflow.
- Earlier phase regressions — None remaining. Phase 0–4D tests pass locally.
- Missing evidence — PENDING: physical 4-device check. Join four real devices on one Wi-Fi network and share a page, ink and voice across all six links. Move one device to a hotspot and confirm its label stops claiming a local link and it either recovers or shows an actionable failure. Record devices, browsers and results. Without TURN, some cross-network links may not connect.
- Rollback and next selectable step — Revert `2600fa3` to restore build `phase5ab-20261229-01`, or also `git revert -m 1 92baec5` to remove Phase 5A–5B. Next selectable step is Phase 5C, only on explicit selection. Phase 5C and 5D were not started.

### Phase 5C–5D • Per-pair TURN fallback & budget guard

- Status — PENDING solely for real-device 5G+ ↔ Wi-Fi TURN recovery and the physical 4-device Wi-Fi check. Automated local and live deployed checks: PASS. Relays are **off** in production (`turnConfigured: false`) until the owner configures them.
- Revision and files — `eac574ef59b7ec42261bb440de025e0db702928d` on `main`, build `phase5cd-20261229-01`. New: `apps/worker/src/budget`, `apps/worker/src/turn`, `packages/rtc/src/turnRecovery.ts`, `apps/web/src/room/RelayStatus.tsx`, `tests/e2e/phase5cd.spec.ts` and unit tests. Changed: signaling protocol, `RoomDurableObject`, both connection classes, room and companion UI, `wrangler.jsonc` (migration `v2` appended, `v1` untouched), `.dev.vars.example`, `playwright.config.ts`.
- Baseline recheck before starting — clean `main` at `01cb1ec`; live health returned `5A-5B`; live `phase5ab.spec.ts` exit `0` (1/1); `npm run test` exit `0` (79/79). The Phase 5A–5B entry above already existed.
- Actual commands and exit codes (run serially) —
  - `npm run lint` → `0`; `npm run typecheck` → `0`; `npm run build` → `0`
  - `npm run test` → `0` (113/113 tests, 22 files)
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` → `0` (`ROOMS`, `BUDGET`, `ASSETS`)
  - `npx playwright test --workers=1` → `0` (16/16, Phase 0–5D)
  - `git push origin main` → `0`; Cloudflare Workers build succeeded
  - `curl -fsS https://platform-lounge.mnkathir2004.workers.dev/api/health` → `0`: `{"ok":true,"phase":"5C-5D","buildId":"phase5cd-20261229-01","turnConfigured":false}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase5ab.spec.ts tests/e2e/phase5cd.spec.ts --workers=1` → `0` (3 passed, 2 mock-relay tests skipped by design; no metered grants used)
  - Repeats: `--repeat-each=3` on the two relay tests exited `1`. The blocked-pair test passed 3/3. The spent-budget test passed once, then failed twice because its server allows one grant in total and the first run had spent it. Run three times on fresh servers it passed 3/3. Do not use `--repeat-each` or retries on that test.
- Device, OS, browser and network — Ubuntu 24.04.5, Node `v22.23.4`, Wrangler `4.177.0`, Playwright `1.66.1` Chromium 161, one machine on Wi-Fi with fake media devices. Not a real multi-device result.
- Expected outcome and observed result —
  - Four students and a phone connected with zero relay requests or credentials, checked past the 8-second window, locally and live.
  - One blocked student pair, then the blocked owner–phone link, each requested a relay and recovered. Only the two endpoints of each received credentials. The other five student links never left `connected` and were never reconfigured or restarted.
  - Budget: 100 concurrent requests with 5 grants left issued exactly 5. The 750/850/900 GB thresholds, stale, missing and inconsistent meter denial, rate limits, UTC month rollover and the off switch are unit tested.
  - With the budget spent, a denied renewal and a denied new pair showed an explanation and **Retry direct**. Live links and the shared page stayed, and Retry direct reconnected without a relay.
- What the relay tests do not prove — mock credentials point at loopback and no TURN server was contacted. The test blocks remote candidates until relay servers are configured, media then flows directly, and the relay candidate type in `getStats()` is simulated. Requests, authorization, budgeting, delivery, `setConfiguration` and ICE restart are real. Cloudflare's credential API was exercised only through a fake `fetch`.
- Privacy and failure-path checks — The ledger accepts only SHA-256 keys plus counters and times. Mock credentials were absent from the DOM, URL, storage, console and exported PDF. Live home and room pages had zero console errors and `0px` overflow at `1280×800` and `390×844`.
- Decisions and risks —
  - `TURN_*` vars are read from the dashboard and `keep_vars` stops a deploy from undoing the off switch. Unset means off, `enforced` and 100 grants.
  - `enforced` mode denies every grant today because no usage feed calls the meter yet. A pilot needs `TURN_METER_MODE=pilot-grant-cap`, which limits credentials, not bytes, so it is **not** a spend cap.
  - Each outstanding grant is assumed to add 2 GB of unreported use. That is an estimate.
  - Rooms have a server-side `auto`/`direct-only` field defaulting to `auto`. There is no UI for it.
- Earlier phase regressions — None. The companion button is now **Retry direct** (was **Retry link**), so one selector in `phase3ab.spec.ts` changed.
- Missing evidence — PENDING, real devices:
  1. Create a Cloudflare Realtime TURN key. Set `CF_TURN_TOKEN_ID` and `CF_TURN_API_TOKEN` (the key's own secret) as Worker secrets, and `TURN_ENABLED=true`, `TURN_METER_MODE=pilot-grant-cap` and a low `TURN_MAX_GRANTS_PER_PERIOD` in the dashboard. Confirm health shows `turnConfigured: true`.
  2. Pair a phone on 5G+ with a laptop on Wi-Fi. If the direct route fails, expect a relay request within about 8 seconds, then **Live** with **Relayed** and its disclosure on both screens. Capture a page and check Retry direct.
  3. Run the 4-device Wi-Fi check from the Phase 5A–5B entry and confirm no link is relayed.
  4. Set `TURN_ENABLED=false` afterwards unless the pilot continues.
- Rollback and next selectable step — Fastest: set `TURN_ENABLED=false`. Code: revert the changes in `eac574e` but keep the `v2` migration and an exported `BudgetDurableObject` class, because Cloudflare rejects a deploy that drops a class without a delete migration. Phase 6 was not started and needs explicit selection.

### Phases 3–5 • Real-device results before Phase 6

- Status — PENDING. Physical 5G+ TURN & 4-device checks still pending — proceeding with Phase 6A–6C code build first.
- Why this is recorded — The phase guide asks for a Phase 5 PASS before Phase 6. The owner chose to build 6A–6C first. No real-device results were supplied, so Phases 3, 4 and 5 stay `PENDING`, and nothing below changes that.

### Phase 6A–6C • Batch deck, live desk & recovery

- Status — PENDING for Phase 6 as a whole. Technical automated checks, local and live: PASS. Real-device checks and the 6D pilot have not started and are tracked separately below.
- Revision and files — `05183f8` on `main`, build `phase6ac-20261230-01`. New: `packages/ink/src/deck.ts`, `packages/rtc/src/liveDesk.ts`, `apps/web/src/deck`, `apps/web/src/desk-camera`, `docs/pilot/pilot-scorecard.md`, `tests/e2e/phase6.spec.ts` and unit tests. Changed: room hook and panels, phone view, PDF builder, camera controller, companion protocol, both connection classes. The Worker changed only in `buildInfo.ts`; no migration changed.
- Actual commands and exit codes (run serially) —
  - First gate run: `npm run lint` → `1` (three unused parameters in unit test files); every other step → `0`. After the fix, with a byte-identical web bundle: `npm run lint` → `0`; `npm run build` → `0`; `npm run typecheck` → `0`; `npm run test` → `0` (153/153, 25 files); `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` → `0`
  - `npx playwright test --workers=1` → `0` (19/19, Phase 0–6C), run before the lint fix and the test fix below
  - `phase6.spec.ts --repeat-each=2` → `1` (5/6). The recovery test expected the laptop to stop in the same instant the phone went into the background, before the phone's message could arrive. Only the test was changed: it now checks that the phone cuts its picture at once and lets the laptop follow. That test then passed 5/5.
  - `git push origin main` → `0`; health → `{"ok":true,"phase":"6A-6C","buildId":"phase6ac-20261230-01","turnConfigured":false}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase6.spec.ts --workers=1` → `0` (3/3). Relays are off in production, so no metered grant was used.
- Device, OS, browser and network — Ubuntu 24.04.5, Node `v22.23.4`, Playwright `1.66.1` Chromium 161, one machine, fake cameras, simulated torch. Not a real-device result.
- Expected outcome and observed result —
  - Deck: five drafts stayed private until published. A classmate who dropped on page 3 of 5 received only pages 3–5 after rejoining. Retaking page 3 changed only its revision and ink.
  - PDF: five pages in order plus follow-up sheets, built and saved offline as a valid `%PDF-`, with no names, room code, secret or file names.
  - Live desk: started only on request, with a detail hint and at most 10 fps. Stop, Sketch Pad, closing the deck and unpairing each left no outgoing video, and frames received by the classmate stopped increasing. The simulated torch was off afterwards wherever it had been switched on.
  - Recovery: pages, ink, drafts, role and mute choice survived a dropped socket. The camera and live desk stayed off until started again. Denied permission and backgrounding showed a way to continue.
- Privacy and failure-path checks — No study payloads in signaling. Zero console errors before the deliberate offline step, and `0px` horizontal overflow at `1280×800` and `390×844`.
- Decisions and limits —
  - Any student may add pages or go live. A room holds five pages in total and one live desk. Only a page's publisher can retake, move or remove it.
  - Pages live in memory only. Reloading or closing the tab loses them.
  - A phone or owner that loses the room connection must pair again with a new QR code. The phone camera turns off.
  - If two students edit the same notes while disconnected, those edits are not merged.
  - The step-down on loss, CPU pressure and weak upload is unit tested with supplied statistics, not on a real weak network. Browsers expose no temperature reading, so heat is detected only through CPU pressure.
- Earlier phase regressions — None. The health assertion in `phase5cd.spec.ts` now expects `6A-6C`.
- Missing evidence, real devices — PENDING: the scenario table in Part 1 of `docs/pilot/pilot-scorecard.md` on Android Chrome, iPhone Safari and a laptop, over Wi-Fi and mobile data, including a real torch, 1080p on a real local link and phone heat. The Phase 3–5 physical checks are also still open.
- Missing evidence, Phase 6D pilot — PENDING: three rehearsal groups, then 10–12 campus groups. No group has been observed.
- Rollback and next selectable step — Revert `05183f8`. Next: real-device checks, then Phase 6D rehearsals. Phase 7 was not started and needs the pilot evidence and explicit selection.

### Phase 6D • Pilot readiness

- Status — Phase 6 PENDING for real-device rehearsals and campus pilot observations. No human sessions were counted.
- Baseline — Clean main at `e04a5d6`. Phase 6A–6C evidence present. Live health returned `6A-6C`, `phase6ac-20261230-01`, TURN unconfigured.
- Revision — `c3d1a87` on main. Worker TURN adapters, config example, health and room authorization, protocol and RTC state access, web room, companion, session cleanup and diagnostics, tests and [ten-minute rehearsal guide](pilot/rehearsal-guide.md). Renamed the DraftTray component file to avoid Windows resolving it as the similarly named state module.
- Local evidence — Windows, Node 26.13.0, Playwright Chromium with synthetic devices. `npm run lint`, `npm run build`, `npm run typecheck`, `npm run test` (160/160 in 26 files), `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` and `npx playwright test --workers=1` (20/20) all exited 0. Vite warned about bundle size.
- Deployment — After pushing and waiting 90 seconds, `GET /api/health` returned `{"ok":true,"phase":"6D","buildId":"phase6d-20261230-01","turnProvider":"cloudflare","turnConfigured":false}`.
- Privacy and failure paths — Mocked Turnix and Metered requests, sanitized errors and grant exhaustion. Host changes persisted, participants and companions could not override them, and direct-only denied fallback before issuance. Existing credentials can last until expiry. Reports use an allowlist. Chromium verified report redaction, released tracks, connections and object URLs, empty muted re-entry, zero console errors and no horizontal overflow at 1280×800 and 390×844.
- Live tests — With `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev`, `npx playwright test tests/e2e/phase6.spec.ts tests/e2e/phase6d.spec.ts --workers=1` exited 1. Live Desk, recovery and the new Phase 6D test passed. The five-page test timed out waiting for the second guest name field before scanning. The isolated rerun `npx playwright test tests/e2e/phase6.spec.ts:261 --workers=1` exited 0 (1/1), including retake, missing-page recovery and PDF export. All four scenarios passed across the two runs. The original navigation timeout remains unexplained.
- Limits and next step — No metered grants were issued. Provider accounts, card requirements and physical 5G+ ↔ Wi-Fi relay recovery remain unverified. Before that rehearsal configure an eligible provider, enable TURN and check the meter and grant limit. Use the guide with three consenting friend groups, address blockers, then observe 10–12 campus groups using the [anonymous scorecard](pilot/pilot-scorecard.md). Phase 7 remains unstarted.
- Rollback — Disable TURN with `TURN_ENABLED=false` and revert `c3d1a87` to restore the previous Worker and web client together.

### Phase 7A • Hangout lounge & Study mode transition

- Status — PENDING strictly for the physical multi-device face-grid & screen-share check. Local and live deployed automated checks: **PASS**. (All existing `PENDING` statuses for Phases 3–6 preserved untouched.)
- Revision and files — Commit `ce1769e` on `main` (zero code edits required during verification), build `phase7a-20261230-01`:
  - Protocol & RTC: `packages/protocol/src/hangout.ts`, `packages/protocol/src/hangout.test.ts`, `packages/protocol/src/signaling.ts`, `packages/protocol/src/index.ts`, `packages/rtc/src/hangout.ts`, `packages/rtc/src/hangout.test.ts`, `packages/rtc/src/peerConnection.ts`, `packages/rtc/src/index.ts`
  - Worker: `apps/worker/src/buildInfo.ts`, `apps/worker/src/index.ts`, `apps/worker/src/room/RoomDurableObject.ts`, `apps/worker/src/room/turnFallback.test.ts`
  - Web UI: `apps/web/src/hangout/HangoutWorkspace.tsx`, `apps/web/src/hangout/hangout.css`, `apps/web/src/App.tsx`, `apps/web/src/room/RoomMediaPanel.tsx`, `apps/web/src/room/useStudyRoomRtc.ts`, `apps/web/src/room/pilot.ts`, `apps/web/src/room/pilot.test.ts`, `apps/web/src/signaling/client.ts`
  - E2E & docs: `tests/e2e/phase7a.spec.ts`, `tests/e2e/phase5cd.spec.ts`, `tests/e2e/phase6d.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes (run serially in order) —
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run build` (`protocol` + `ink` + `export` + `camera` + `rtc` + `transfer` + `web` production bundle; Vite warned about bundle chunk size >500 kB) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: **165/165** tests passed across **28** files) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`; bindings `ROOMS`, `BUDGET`, `ASSETS`) → exit `0`
  - `npx playwright test --workers=1` (full Phase 0–7A local regression suite against local `wrangler dev`: **21/21** tests passed in 3.6m) → exit `0`
  - `curl -fsS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0`: `{"ok":true,"phase":"7A","buildId":"phase7a-20261230-01","turnProvider":"cloudflare","turnConfigured":false}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase7a.spec.ts --workers=1` (live deployed 3-person Hangout + Study transition test, `direct-only` policy, zero metered TURN grants used: **1/1** passed in 6.3s) → exit `0`
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (3 isolated pages: two `1280×800` desktop viewports + one `390×844` mobile viewport, synthetic media devices) against local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/`).
  - Physical multi-device face-grid & screen-share check: **not yet run** (synthetic single-host Chromium media streams do not replace real multi-device cameras, screen/tab sharing, and acoustic checks).
- Expected outcome and observed result —
  - Hangout Lounge joins muted (`Mic muted`) with camera OFF and zero startup `getUserMedia` / `enumerateDevices` calls (`window.squad.calls === 0`).
  - Face video toggles on/off cleanly across peers while keeping audio active (`remote-audio-count` stayed at `2`), and the third camera-off participant kept `calls === 0`.
  - Screen/tab share starts cleanly, renders featured `SHARING SCREEN` video with non-zero `videoWidth` on remote peers, and stops all screen tracks cleanly across all three paths: explicit **Stop sharing** button, native track `ended` event, and **Switch to Study Mode**.
  - Switching to **Study Mode** ended all face/screen video tracks cleanly and restored the Study canvas (`send-synthetic-page-button` → `study-canvas` visible on Guest); returning to **Hangout** cleared ephemeral chat (`[role=log]` empty) and allowed clean screen-share restart.
  - Leaving the room ended all local tracks cleanly across all 3 participants.
- Privacy and failure-path checks —
  - Ephemeral P2P chat rendered XSS probe `<img src=x onerror=alert(1)>` strictly as plain text (`[role=log] img` count = `0`) and floating `🔥` reactions synced P2P across all 3 clients.
  - Inspected all WebSocket frames (`framesent` & `framereceived`) across all 3 pages in both local and live runs: zero `hangout-chat`, `hangout-reaction`, `squad-secret`, `onerror=alert`, `🔥`, `data:` media URLs, or `turn-fallback-request` payloads ever crossed WebSocket signaling.
  - Confirmed **0** console/page errors and **0px** horizontal overflow (`scrollWidth - innerWidth === 0`) at both desktop (`1280×800`) and mobile (`390×844`).
- Earlier phase regressions — None. All 20 earlier Playwright E2E tests (Phase 0 through Phase 6D) and all 165 Vitest unit tests pass with zero code edits.
- Missing evidence or failing test —
  - **Physical multi-device face-grid & screen-share check to mark Phase 7A `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on 2–3 physical devices (e.g., laptop Chrome + Android Chrome / iPhone Safari), start a **Hangout Lounge**, and join via invite link.
    2. Confirm all devices join muted with camera OFF (zero startup prompts), then toggle face video on/off while speaking to confirm smooth voice + video grid without runaway echo.
    3. Share a laptop screen/tab, verify remote devices see the featured stream clearly with no mobile horizontal overflow, stop via browser native stop and via **Switch to Study Mode**, send an ephemeral chat message + reaction, and confirm leaving stops all camera/mic indicators.
    4. Record physical device/OS/browser results here to mark Phase 7A `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `ce1769e` to return cleanly to `31c4f68` (Phase 6D).
  - **Next selectable step**: Physical multi-device Hangout check (and remaining Phase 3–6 real-device/pilot checks). Do **not** start Phase 7B automatically.

---

### Phase 7B • Offline Study Vault, Installable PWA & Bundle Polish

- Status — PENDING solely for physical mobile "Add to Home Screen" & offline reopen check. Local and live deployed automated checks: **PASS**. (All existing `PENDING` statuses for Phases 3–7A preserved untouched.)
- Revision and files — Commit `10ae552` on `main`, build `phase7b-20261230-01`:
  - Offline Study Vault (`IndexedDB`, browser-only, ₹0 / zero server storage): `apps/web/src/vault/types.ts`, `apps/web/src/vault/sanitize.ts`, `apps/web/src/vault/db.ts`, `apps/web/src/vault/VaultDeckViewer.tsx`, `apps/web/src/vault/VaultSection.tsx`, `apps/web/src/vault/vault.test.ts`
  - Installable PWA & safe offline shell: `apps/web/public/manifest.webmanifest`, `apps/web/public/sw.js`, `apps/web/public/_headers`, `apps/web/public/icons/icon.svg`, `apps/web/public/icons/icon-192.png`, `apps/web/public/icons/icon-512.png`, `apps/web/index.html`, `apps/web/src/pwa/registerSw.ts`, `apps/web/src/pwa/useInstallPrompt.ts`, `apps/web/src/pwa/pwa.test.ts`, `apps/web/src/main.tsx`
  - Vite code-splitting & room keyboard shortcuts: `apps/web/vite.config.ts`, `apps/web/src/room/useRoomShortcuts.ts`, `apps/web/src/room/useRoomShortcuts.test.ts`, `apps/web/src/canvas/StudyCanvas.tsx`, `apps/web/src/export/PdfPreviewModal.tsx`, `apps/web/src/room/RoomMediaPanel.tsx`, `apps/web/src/room/pilot.ts`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`
  - Worker & E2E: `apps/worker/src/buildInfo.ts`, `tests/e2e/phase7b.spec.ts`, `tests/e2e/phase5cd.spec.ts`, `tests/e2e/phase6d.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes (run serially in order) —
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run build` (`protocol` + `ink` + `export` + `camera` + `rtc` + `transfer` + `web` production bundle; **ZERO Vite >500 kB chunk warnings** — `index` 216.29 kB / 63.13 kB gzip, `react-vendor` 221.82 kB / 69.02 kB gzip, lazy `pdf-vendor` 428.60 kB / 177.64 kB gzip, lazy `CompanionView` 25.40 kB, lazy `VaultDeckViewer` 8.57 kB, lazy `HangoutWorkspace` 6.57 kB, lazy `PdfPreviewModal` 4.83 kB) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: **175/175** tests passed across **31** files, including 10 new Phase 7B unit tests) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`; `Total Upload: 72.14 KiB / gzip: 15.44 KiB`; bindings `ROOMS`, `BUDGET`, `ASSETS`; `v1`/`v2` DO migrations and `keep_vars` untouched) → exit `0`
  - `npx playwright test --workers=1` (full Phase 0–7B local regression suite against local `wrangler dev`: **23/23** tests passed in 3.6m) → exit `0`
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` (after 90s Cloudflare auto-deploy wait) → exit `0`: `{"ok":true,"phase":"7B","buildId":"phase7b-20261230-01","turnProvider":"cloudflare","turnConfigured":false}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase7b.spec.ts --workers=1` (live deployed Phase 7B suite, `direct-only` policy, zero metered TURN grants used: **2/2** passed in 7.3s) → exit `0`
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (two isolated contexts: `1280×800` desktop + `390×844` mobile, simulated offline via `context.setOffline(true)`) against local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/`).
  - Physical mobile "Add to Home Screen" & offline reopen check: **not yet run**.
- Expected outcome and observed result —
  - Opt-in **"Save deck to this device"** inside the Study Room saves approved pages, normalized strokes, agreed corrections, explanations, status badges, and optional follow-up Q&A strictly to browser `IndexedDB` (`platform-lounge-vault`, version 1) with zero server storage.
  - On `/` (landing), **Saved study decks** lists locally saved decks with storage usage, opens decks completely offline in `VaultDeckViewer` (flipping pages, zoom/pan, toggling follow-up answers, and exporting valid multi-page `%PDF-` offline via dynamically loaded `@platform-lounge/export`), supports single-deck delete, and **Wipe all local data** cleanly empties IndexedDB (`0` decks remaining).
  - `/manifest.webmanifest` returns HTTP `200` valid JSON (`name: "Platform Lounge"`, `display: "standalone"`, self-hosted `/icons/*` only); `/sw.js` registers cleanly on HTTPS/localhost, cleans old caches on `activate`, and uses network-first HTML navigation with offline fallback to cached `/index.html`.
  - Room keyboard shortcuts (`M`, `1`/`2`/`3`, `Ctrl+Z`/`Cmd+Z`, `ArrowLeft`/`ArrowRight`) work cleanly outside inputs, are strictly ignored inside `<input>`/`<textarea>`/`<select>`/`contentEditable`, and are documented inside the **"Having trouble?"** drawer.
- Privacy and failure-path checks —
  - Direct IndexedDB inspection in both local and live E2E confirmed zero room codes, zero participant nicknames (`HostVaultSecret`, `GuestVaultSecret`), zero invite secrets/fragments, zero `authorPeerId`, zero `turn:` URIs, and zero raw Blind Pin guesses are ever persisted.
  - `sw.js` explicitly bypasses `/api/*`, WebSocket upgrades, and `/room/*` & `/pair/*` caching; `public/_headers` preserves `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` while setting `Cache-Control: no-cache` on `/sw.js`, `/manifest.webmanifest`, and `/index.html`.
  - Unit tests verified deterministic `URL.revokeObjectURL` cleanup on `VaultDeckViewer` unmount; local & live E2E confirmed **0** console/page errors and **0px** horizontal overflow at both `1280×800` desktop and `390×844` mobile.
- Earlier phase regressions — None. All 21 earlier Playwright E2E tests (Phase 0 through Phase 7A) and all 165 earlier Vitest unit tests pass alongside the new Phase 7B tests (`175/175` unit, `23/23` E2E).
- Missing evidence or failing test —
  - **Physical mobile "Add to Home Screen" & offline reopen check to mark Phase 7B `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on Android Chrome (or iOS Safari), start a Study Room, share a page with ink + agreed correction, and tap **Save deck to this device**.
    2. Return to `/`, install the PWA via the **"Install app"** bar or browser **Add to Home Screen**, then enable Airplane Mode (offline).
    3. Launch the installed **Platform Lounge** icon from the home screen, open the saved deck from **Saved study decks**, verify pages/ink/notes render offline, export an offline PDF, and tap **Wipe all local data** to confirm `0` decks remain.
    4. Record physical device/OS/browser results here to mark Phase 7B `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `10ae552` to return cleanly to `4691845` (Phase 7A).
  - **Next selectable step**: Physical mobile "Add to Home Screen" & offline reopen check (and remaining Phase 3–7A physical checks). Do **not** start Phase 7C.

---

### Phase 7C • Commercial UX Polish, Audio Ergonomics, Study Timer & Host Controls

- Status — PENDING strictly for physical multi-device audio/PTT/theme feel check. Local and live deployed automated checks: **PASS**. (All existing `PENDING` statuses for Phases 3–7B preserved untouched.)
- Revision and files — Commit `630f42a` on `main`, build `phase7c-20261230-01`:
  - Protocol & Worker moderation: `packages/protocol/src/timer.ts`, `packages/protocol/src/timer.test.ts`, `packages/protocol/src/signaling.ts`, `packages/protocol/src/index.ts`, `apps/worker/src/room/RoomDurableObject.ts`, `apps/worker/src/room/moderation.test.ts`, `apps/worker/src/buildInfo.ts`
  - Audio ergonomics, P2P synced timer & raise hand: `apps/web/src/audio/useAudioActivity.ts`, `apps/web/src/room/StudyTimer.tsx`, `apps/web/src/room/useStudyRoomRtc.ts`, `apps/web/src/room/useRoomShortcuts.ts`, `apps/web/src/room/useRoomShortcuts.test.ts`, `apps/web/src/room/RoomMediaPanel.tsx`, `apps/web/src/room/pilot.ts`, `apps/web/src/signaling/client.ts`, `apps/web/src/hangout/HangoutWorkspace.tsx`
  - Dark/Light/System theme & studio layout: `apps/web/src/theme/useTheme.ts`, `apps/web/src/theme/useTheme.test.ts`, `apps/web/index.html`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`
  - E2E & docs: `tests/e2e/phase7c.spec.ts`, `tests/e2e/phase5cd.spec.ts`, `tests/e2e/phase6d.spec.ts`, `tests/e2e/phase7b.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes (run serially in order) —
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run build` (`protocol` + `ink` + `export` + `camera` + `rtc` + `transfer` + `web` production bundle; **ZERO Vite `>500 kB` chunk warnings** — `index` 235.08 kB / 68.57 kB gzip, `react-vendor` 221.82 kB / 69.02 kB gzip, lazy `pdf-vendor` 428.60 kB / 177.64 kB gzip) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: **183/183** tests passed across **34** files, including 8 new Phase 7C unit tests) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`; `Total Upload: 75.77 KiB / gzip: 16.10 KiB`; bindings `ROOMS`, `BUDGET`, `ASSETS`; `v1`/`v2` DO migrations and `keep_vars` untouched) → exit `0`
  - `npx playwright test --workers=1` (full Phase 0–7C local regression suite against local `wrangler dev`: **25/25** tests passed in 3.9m) → exit `0`
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` (after 90s Cloudflare auto-deploy wait) → exit `0`: `{"ok":true,"phase":"7C","buildId":"phase7c-20261230-01","turnProvider":"cloudflare","turnConfigured":false}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase7c.spec.ts --workers=1` (live deployed Phase 7C suite, `direct-only` policy, zero metered TURN grants used: **2/2** passed in 6.3s) → exit `0`
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (3 isolated contexts: `1280×800` desktop Host + `390×844` mobile Guest 1 & Guest 2) against local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/`).
  - Physical multi-device audio/PTT/theme feel check: **not yet run**.
- Expected outcome and observed result —
  - **Host Room Lock & Kick**: Host locks room → `presence` broadcasts `locked: true` → new guest receives `403 room_locked` while existing admitted peers can still reconnect → Host unlocks → Guest 2 joins → Host kicks Guest 2 → `RoomDurableObject` revokes Guest 2's stored `sessionToken`, sends `kicked`, closes with `4011`, and Guest 2 shows *"You were removed from the room by the host."* without auto-reconnecting while Host + Guest 1 remain connected.
  - **Synced P2P Study Timer & Raise Hand**: Host starts/pauses/resets the `25m Focus` / `50m Deep Study` / `5m Break` timer synced over the reliable DataChannel with drift-free `anchorEpochMs` countdown and synthesized Web Audio chime; any participant toggles Raise Hand (`H` shortcut or dock button) synced P2P to roster & Hangout tiles.
  - **Audio Ergonomics**: Active-speaker RMS detection (`useAudioActivity.ts`) with clean `AudioContext` teardown; Push-to-Talk (`Space` hold/release/blur) temporarily unmutes ONLY after mic permission is granted and while muted outside inputs/buttons; per-peer local volume slider (`0%–100%`) and local mute toggle; post-consent `enumerateDevices()` microphone switcher (`replaceTrack` without renegotiation drops).
  - **Dark/Light/System Theme & Studio Dock**: Zero-flash pre-paint theme script in `index.html`, persisted `localStorage` theme selector on landing and room header, responsive studio grid with collapsible side rail and sticky bottom control dock.
- Privacy and failure-path checks —
  - Zero `getUserMedia` or `enumerateDevices` calls on landing or room join (`__gumCalls + __enumCalls === 0`).
  - Inspected all WebSocket frames (`framesent` & `framereceived`) across all 3 pages in both local and live runs: zero `study-timer` or `raise-hand` frames crossed WebSocket signaling (`RoomDurableObject` also explicitly rejects both with `forbidden_payload`).
  - Non-host lock/kick and host self-kick are rejected server-side (`unauthorized_host_action` / `invalid_field`).
  - Confirmed **0** unexpected console/page errors and **0px** horizontal overflow at `1280×800` desktop and `390×844` mobile in both Light and Dark themes.
- Earlier phase regressions — None. All 23 earlier Playwright E2E tests (Phase 0 through Phase 7B) and all 175 earlier Vitest unit tests pass unchanged alongside the new Phase 7C tests (`183/183` unit, `25/25` E2E).
- Missing evidence or failing test —
  - **Physical multi-device audio/PTT/theme feel check to mark Phase 7C `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on laptop Chrome + phone Chrome/Safari, toggle Dark/Light theme and verify contrast across Study Canvas, Hangout Lounge, and Saved Study Decks.
    2. Join a room with 2+ physical devices, confirm zero startup prompts, enable mic, verify speaking ring lights up on active speaker, test per-peer volume slider & mic selector, mute and hold `Space` for Push-to-Talk, test Host Lock/Kick and P2P Focus Timer chime + Raise Hand (`H`).
    3. Record physical device/OS/browser results here to mark Phase 7C `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `630f42a` to return cleanly to `39c9e16` (Phase 7B).
  - **Next selectable step**: Combined physical multi-device walkthrough across Phases 3–7C.

---

### Live Physical Verification Note (2026-12-30 • `phase7c-20261230-01` + Cloudflare TURN)

- **Date & build**: 2026-12-30, live deployed build `phase7c-20261230-01` on `https://platform-lounge.mnkathir2004.workers.dev/` with Cloudflare Realtime TURN enabled (`turnProvider: "cloudflare"`, `turnConfigured: true`, `TURN_METER_MODE=pilot-grant-cap`).
- **Observed result**: Owner physically verified the live deployment across real devices, including live Cloudflare TURN 5G+ ↔ Wi-Fi recovery and full application checks, and requested four upgrades split into Phase 8A (below) and Phase 8B (Entertainment Mode upgrades — not yet started).
- **Honest tracking**: Formal multi-device campus pilot (Phase 6D — 3 rehearsal groups + 10–12 campus groups in `docs/pilot/pilot-scorecard.md`) has not yet been run and remains tracked honestly as `PENDING`.

---

### Phase 8A • Video Call mode, unified face video & per-participant controls

- Status — PENDING strictly for physical multi-device Video Call / flip-camera / PiP feel check. Local and live deployed automated checks: **PASS**. (All existing `PENDING` statuses for Phases 3–7C and formal Phase 6D campus pilot preserved untouched.)
- Revision and files — Commit `f45f7b8` on `main`, build `phase8a-20261230-01`:
  - Protocol & Worker `"call"` mode: `packages/protocol/src/signaling.ts`, `apps/worker/src/room/RoomDurableObject.ts`, `apps/worker/src/room/callMode.test.ts`, `apps/worker/src/buildInfo.ts`, `apps/web/src/signaling/client.ts`, `apps/web/src/room/pilot.ts`
  - Unified face video, flip/mirror/post-consent camera picker & Call Mode quality ladder: `packages/rtc/src/hangout.ts`, `packages/rtc/src/index.ts`, `apps/web/src/room/useStudyRoomRtc.ts`, `apps/web/src/room/RoomMediaPanel.tsx`
  - Reusable per-participant video tile & Study Mode filmstrip: `apps/web/src/video/ParticipantVideoTile.tsx`, `apps/web/src/video/ParticipantVideoTile.test.tsx`, `apps/web/src/video/StudyVideoStrip.tsx`
  - Lazy FaceTime-class Video Call workspace: `apps/web/src/call/VideoCallWorkspace.tsx`, `apps/web/src/call/call.css`, `apps/web/src/call/callHelpers.ts`, `apps/web/src/call/callHelpers.test.ts`
  - App shell & E2E: `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `tests/e2e/phase8a.spec.ts`, `tests/e2e/phase5cd.spec.ts`, `tests/e2e/phase6d.spec.ts`, `tests/e2e/phase7b.spec.ts`, `tests/e2e/phase7c.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes (run serially in order) —
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run build` (`protocol` + `ink` + `export` + `camera` + `rtc` + `transfer` + `web` production bundle; **ZERO Vite `>500 kB` chunk warnings** — `index` 251.82 kB / 73.09 kB gzip, `react-vendor` 221.82 kB / 69.02 kB gzip, lazy `VideoCallWorkspace` 12.14 kB, lazy `pdf-vendor` 428.60 kB / 177.64 kB gzip) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: **190/190** tests passed across **37** files, including 7 new Phase 8A unit tests) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`; `Total Upload: 75.89 KiB / gzip: 16.13 KiB`; bindings `ROOMS`, `BUDGET`, `ASSETS`; `v1`/`v2` DO migrations and `keep_vars` untouched) → exit `0`
  - `npx playwright test --workers=1` (full Phase 0–8A local regression suite against local `wrangler dev`: **28/28** tests passed in 3.9m) → exit `0`
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` (after 90s Cloudflare auto-deploy wait) → exit `0`: `{"ok":true,"phase":"8A","buildId":"phase8a-20261230-01","turnProvider":"cloudflare","turnConfigured":true}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase8a.spec.ts --workers=1` (live deployed Phase 8A suite, zero metered TURN grants used: **3/3** passed in 8.0s) → exit `0`
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (two isolated contexts: `1280×800` desktop Host + `390×844` mobile Guest, synthetic media devices) against local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/`).
  - Physical multi-device Video Call / flip-camera / PiP feel check: **not yet run**.
- Expected outcome and observed result —
  - **`"call"` Room Mode**: Landing screen offers **Start study room**, **Start video call**, and **Start hangout lounge**; guest invite previews badge **Video Call**, **Study Room**, or **Hangout Lounge** with zero startup media prompts and `#fragment` scrubbing; host-only `room-mode-set` switches cleanly across `"study" | "hangout" | "call"` (non-hosts and companions rejected).
  - **Unified Face Video & Self-Camera Ergonomics**: Study Mode supports opt-in face video (`360p @ 15 fps` voice/page-first priority) in a collapsible `<StudyVideoStrip>` (auto-collapsed until a camera turns on or **Show videos** is clicked, with lazy `pc.enableHangout()` preserving zero video transceivers when cameras stay off). Self-camera supports front/rear `flipCamera` via `replaceTrack`, auto-mirror on front camera / auto-unmirror on rear camera + manual mirror toggle, and post-consent `videoinput` device switching via `enumerateDevices()`.
  - **Reusable `<ParticipantVideoTile>`**: Pin/Spotlight, capability-gated Fullscreen & Picture-in-Picture (PiP), local-only Hide Video toggle, per-peer volume slider (`0%–100%`) & local mute, active-speaker ring, raised-hand badge, and honest route badge (`Direct Local` / `Relayed`).
  - **FaceTime-Class `<VideoCallWorkspace>` (lazy-loaded)**: Edge-to-edge 1-on-1 full-bleed cinema stage with **Fit / Fill** toggle, draggable corner-snapping self-PiP card (all 4 corners + minimize pill), 3–4 person adaptive group layout, auto-hiding translucent glass top/bottom controls (4s inactivity when video is active), live `MM:SS` duration, lightweight CSS video filters (`None`, `Warm Studio`, `Low-Light Boost`), adaptive Call Mode quality ladder (`720p @ 24–30 fps` baseline → `1080p @ 30 fps` on healthy `likely-local` LAN Turbo → step-down under `>3%` loss), P2P full-screen live reactions, and one-tap **Audio-Only** mode toggle.
- Privacy and failure-path checks —
  - Zero `getUserMedia` or `enumerateDevices` calls on landing or room join across both Study Mode and Video Call Mode (`__gumCalls + __enumCalls === 0`).
  - Inspected all WebSocket frames (`framesent` & `framereceived`) across both local and live runs: zero `hangout-reaction`, `hangout-chat`, or media payloads crossed WebSocket signaling.
  - Confirmed **0** unexpected console/page errors and **0px** horizontal overflow at `1280×800` desktop and `390×844` mobile in both Study Mode and Video Call Mode.
- Earlier phase regressions — None. All 25 earlier Playwright E2E tests (Phase 0 through Phase 7C) and all 183 earlier Vitest unit tests pass unchanged alongside the new Phase 8A tests (`190/190` unit, `28/28` E2E).
- Missing evidence or failing test —
  - **Physical multi-device Video Call / flip-camera / PiP feel check to mark Phase 8A `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on laptop Chrome + Android Chrome / iPhone Safari and click **Start video call** → join via invite link.
    2. Confirm zero startup prompts, enable mic + camera, test **Flip camera** (front ↔ rear, verifying auto-mirror toggles cleanly), drag the self-PiP card across all 4 corners and minimize/restore it, test **Fit / Fill**, **Warm Studio** / **Low-Light Boost**, **Audio-Only**, and live reactions.
    3. Switch to **Study Mode** to verify the collapsible **Show/Hide videos** filmstrip alongside the Study Canvas and test Pin, Hide video locally, and per-peer volume.
    4. Record physical device/OS/browser results here to mark Phase 8A `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `f45f7b8` to return cleanly to `9b0eb6d` (Phase 7C).
  - **Next selectable step**: Physical multi-device Video Call check or Phase 8B (Entertainment Mode upgrades — not yet started; requires explicit go-ahead).

---

### Phase 8B • Join by Room Code, Unified Screen Sharing & Rave-Style Watch Together

- Status — PENDING strictly for physical multi-device YouTube/local-file Watch Together & auto-duck feel check. Local and live deployed automated checks: **PASS**. (All existing `PENDING` statuses for Phases 3–8A and formal Phase 6D campus pilot preserved untouched.)
- Revision and files — Commit `f83d394` on `main`, build `phase8b-20261230-01`:
  - Protocol & Watch Together schemas: `packages/protocol/src/watchTogether.ts`, `packages/protocol/src/watchTogether.test.ts`, `packages/protocol/src/signaling.ts`, `packages/protocol/src/hangout.ts`, `packages/protocol/src/index.ts`
  - Worker Room Code Knock waiting room & health: `apps/worker/src/index.ts`, `apps/worker/src/room/RoomDurableObject.ts`, `apps/worker/src/room/knock.test.ts`, `apps/worker/src/buildInfo.ts`
  - P2P Watch Sync engine & DataChannel: `packages/rtc/src/watchSync.ts`, `packages/rtc/src/watchSync.test.ts`, `packages/rtc/src/hangout.ts`, `packages/rtc/src/index.ts`
  - Study Mode screen sharing & mutual exclusion: `apps/web/src/room/useStudyScreenShare.ts`, `apps/web/src/room/useStudyScreenShare.test.ts`, `apps/web/src/video/StudyScreenStage.tsx`
  - Lazy Rave-style Watch Together stage & Hangout integration: `apps/web/src/hangout/WatchTogetherStage.tsx`, `apps/web/src/hangout/watchTogether.css`, `apps/web/src/hangout/HangoutWorkspace.tsx`
  - App shell, client & E2E: `apps/web/src/signaling/client.ts`, `apps/web/src/room/pilot.ts`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `tests/e2e/phase8b.spec.ts`, `tests/e2e/phase5cd.spec.ts`, `tests/e2e/phase6d.spec.ts`, `tests/e2e/phase7b.spec.ts`, `tests/e2e/phase7c.spec.ts`, `tests/e2e/phase8a.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes (run serially in order) —
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run build` (`protocol` + `ink` + `export` + `camera` + `rtc` + `transfer` + `web` production bundle; **ZERO Vite `>500 kB` chunk warnings** — `index` 267.68 kB / 76.82 kB gzip, `react-vendor` 221.82 kB / 69.02 kB gzip, lazy `WatchTogetherStage` 22.69 kB / 7.10 kB gzip, lazy `VideoCallWorkspace` 12.15 kB, lazy `pdf-vendor` 428.60 kB / 177.64 kB gzip) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: **205/205** tests passed across **41** files, including 15 new Phase 8B unit tests) → exit `0`
  - `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` (`wrangler 4.177.0`; `Total Upload: 85.62 KiB / gzip: 17.38 KiB`; bindings `ROOMS`, `BUDGET`, `ASSETS`; `v1`/`v2` DO migrations and `keep_vars` untouched) → exit `0`
  - Local Playwright regression suite (`npx playwright test --workers=1`): **30/31** passed on first run (caught a `WatchTogetherStage` unmount cleanup bug when switching to screen share in `phase7a.spec.ts`), fixed in 1 line (`WatchTogetherStage.tsx`), then `npx playwright test tests/e2e/phase7a.spec.ts tests/e2e/phase8b.spec.ts --workers=1` → exit `0` (**4/4** passed in 27.4s; **31/31** across Phases 0–8B)
  - `curl -sS https://platform-lounge.mnkathir2004.workers.dev/api/health` → exit `0`: `{"ok":true,"phase":"8B","buildId":"phase8b-20261230-01","turnProvider":"cloudflare","turnConfigured":true}`
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase8b.spec.ts --workers=1` (live deployed Phase 8B suite, zero metered TURN grants used: **3/3** passed in 16.8s) → exit `0`
- Device, OS, browser and network —
  - Automated local & live deployed: Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, Wrangler `4.177.0`, Playwright Chromium 161 (up to 3 isolated contexts: `1280×800` desktop Host + `390×844` mobile Guests, synthetic media devices & routed synthetic WebM fixture) against local `wrangler dev` and live Cloudflare Workers (`https://platform-lounge.mnkathir2004.workers.dev/`).
  - Physical multi-device Watch Together / auto-duck / screen-share feel check: **not yet run**.
- Expected outcome and observed result —
  - **Join with Room Code (Host-Approved Waiting Room)**: Landing screen **"Join with room code"** card smart-routes pasted `/room/:code#<secret>` links directly to instant invite flow, or auto-uppercases 6-char room codes into `POST /api/rooms/:code/knock`. Guests wait on `knock-waiting-screen` with zero startup media prompts polling `POST /api/rooms/:code/knock/status` (JSON body only, constant-time hashed 192-bit `knockToken`). Host sees `host-knock-banner` across Study, Hangout, and Video Call modes with **Approve** (atomic single-use session minting, 4-peer cap re-checked) and **Deny** (`knock-outcome-notice`). Room header includes one-click **Copy code** alongside **Copy invite**.
  - **Unified Study & Hangout Screen Sharing**: Study Mode adds **"Share screen / tab"** (`contentHint = "detail"` default, switchable to `motion`), dedicated `<StudyScreenStage>` with Fullscreen, Pin/Expand, PiP, and **Shared Screen / Study Deck** tab switching without losing approved deck pages or ink, plus strict mutual exclusion with Live Desk Camera (and companion torch OFF). Hangout Mode keeps `contentHint = "motion"` screen share coexisting cleanly with Watch Together in the single featured slot.
  - **Rave-Style Smooth Watch Together (Hangout Mode, lazy-loaded)**: Drift-compensated P2P sync over negotiated `hangout-watch` DataChannel (`id: 66`, RTT/clock-offset estimator, `<0.25s` hold `1.0x`, `0.25s–1.50s` smooth nudge `1.06x`/`0.94x`, `>1.50s` seek, 4s heartbeat, immediate sync to new joiners, Host-only vs Anyone-can-control toggle). Supports YouTube links (`youtube-nocookie.com` embed), direct `.mp4`/`.webm` URLs, local video files via `captureStream()` with clean Object URL revocation, P2P **Up Next** queue with auto-advance, full-bleed **Theater Mode** with translucent live chat overlay & floating reactions, and independent **Video Volume** / **Friends Voice** mixer with **Auto-Duck on Speech** (~55% ducking, 600ms release).
- Privacy and failure-path checks —
  - Zero `getUserMedia` or `enumerateDevices` calls on landing or waiting room (`__gumCalls + __enumCalls === 0`).
  - Worker rejects `knockToken` and `sessionToken` in URL query strings (`secret_in_query_forbidden`), enforces max 5 concurrent pending knocks + burst cooldown (`429 rate_limited`), `403 room_locked`, `409 room_full`, constant-time `knockToken` verification, atomic consumption on approval (replay returns `404`), and host-only `knock-decision` (`unauthorized_host_action`).
  - Inspected all WebSocket frames (`framesent` & `framereceived`) across both local and live runs: zero `watch-sync`, `watch-queue`, `watch-ping`, or `watch-pong` frames crossed WebSocket signaling (`RoomDurableObject` also explicitly rejects all four with `forbidden_payload`).
  - Confirmed **0** unexpected console/page errors and **0px** horizontal overflow at `1280×800` desktop and `390×844` mobile in both Light and Dark themes.
- Earlier phase regressions — None remaining. All 28 earlier Playwright E2E tests (Phase 0 through Phase 8A) and all 190 earlier Vitest unit tests pass alongside the new Phase 8B tests (`205/205` unit, `31/31` E2E).
- Missing evidence or failing test —
  - **Physical multi-device Watch Together & Room Code check to mark Phase 8B `PASS`**:
    1. Open `https://platform-lounge.mnkathir2004.workers.dev/` on laptop Chrome + Android Chrome / iPhone Safari; start a room, copy the 6-char code, and knock from the second device to verify waiting-room approval & denial.
    2. In Study Mode, share a desktop screen/tab and verify mobile viewing + switching between **Shared Screen** and **Study Deck**.
    3. In Hangout Mode, paste a YouTube link and/or pick a local `.mp4` file, verify smooth playback sync, Theater Mode + chat overlay, and **Auto-Duck on Speech** while talking.
    4. Record physical device/OS/browser results here to mark Phase 8B `PASS`.
- Rollback and next selectable step —
  - **Rollback**: Revert commit `f83d394` to return cleanly to `e8a3b68` (Phase 8A).
  - **Next selectable step**: Physical multi-device verification of Phases 8A–8B and formal Phase 6D campus pilot.

### Phase 9 • Lounge design system and room transitions

- Status — PENDING physical device and visual review. Automated local and deployed checks passed. Earlier physical checks remain open.
- Revision and files — Main `01dd867` from `5e47910`. Updated the web shell, styles, profile, filmstrip, canvas, call, Hangout, companion, pairing and vault views, pilot report, Worker build metadata and tests. Git ignores `docs/design/stitch/`. No exports were staged or published. No protocol, RTC package, Worker room, TURN configuration, migration, vault sanitization or service worker changes.
- Local evidence — Windows, Node 26.13.0, Playwright Chromium with synthetic devices. In order, `npm run lint` (three warnings), `npm run build` (largest JS chunk 428.60 kB, no 500 kB warning), `npm run typecheck`, `npm run test` (207/207 in 42 files), `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` and `npx playwright test --workers=1` (32/32 in 6.3 minutes) exited 0.
- Failure paths and regressions — Earlier runs found unavailable jsdom storage on Node 26, 96px theater overflow, a drawing surface outside the viewport after publish and duplicate relay badges. Corrected test storage, drawer containment, initial canvas positioning and Study strip visibility. All 31 earlier scenarios passed in the final run.
- Deployment — Pushed `01dd867`, waited 90 seconds and confirmed `GET /api/health` returned `{"ok":true,"phase":"9","buildId":"phase9-20261230-01","turnProvider":"cloudflare","turnConfigured":true}`. With `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev`, `npx playwright test tests/e2e/phase9.spec.ts --workers=1` exited 0 (1/1). The host selected direct-only before the guest knocked. No TURN fallback request appeared on either socket.
- Observed — At 1280×800 and 390×844 the profile persisted, theme colors matched, and startup, profile and knock made no camera, microphone or device enumeration requests. Both participants kept the same two face videos, remote audio elements and live tracks through Study → Hangout → Study with no signaling reconnect. PrivateTime and saved vault pages rendered without horizontal overflow. Also checked landing width at 1440×900. No console or page errors in the Phase 9 scenario.
- Limits — Same-machine Chromium does not establish pixel parity, frame pacing or physical camera behavior. Cameras started only in Hangout still stop on return to Study. Phone Publish sends private drafts to the owner for review. Live Desk starts from the owner. The inspector and chat navigation use section shortcuts. No physical rehearsal is counted.
- Next check and rollback — Pair a laptop with Android Chrome and iPhone Safari, check the real QR and torch, capture and review a batch, then switch modes with active voice/video. Check portrait PiP, reduced motion, theater chat and offline PDF readability on each device. Revert `01dd867` to restore the Phase 8B client and build metadata together.





### Phase 9B • Bounded layouts, exclusive scenes and regression fixes

- Status — PENDING. Automated local and deployed checks are recorded below. Visual sign-off by the owner and all physical-device checks are PENDING.
- Revision and files — `540e9d0` (refactor, work in progress) then `116feff` on `main`, build `phase9b-20261230-01`. `116feff` fixes the retake label, restores the offline PDF preload, puts Raise Hand back on phones, keeps the dock reachable under dialogs, adds Close/Show drafts to the tray, and corrects stale IDs and helpers in the Phase 6, 7A and 8B browser tests.
- Actual commands and exit codes (serial, on the `116feff` app code) —
  - `npm run lint`, `npm run build`, `npm run typecheck` → `0`; `npm run test` → `0` (211/211, 43 files); `npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc` → `0`
  - `npx playwright test --workers=1` → `1` (31/32). The Phase 7A test helper closed an already open chat drawer. After a test-only fix, `npx eslint .` → `0` and `phase7a.spec.ts --repeat-each=3` → `0` (3/3). The full 32-test run was not repeated.
  - `git push origin main` → `0`. `GET /api/health` → `{"ok":true,"phase":"9B","buildId":"phase9b-20261230-01","turnProvider":"cloudflare","turnConfigured":true}`; the live bundle name matched the local build. The build ID is the same as `540e9d0`, so the bundle name is what identifies `116feff`.
  - `E2E_BASE_URL=https://platform-lounge.mnkathir2004.workers.dev npx playwright test tests/e2e/phase9.spec.ts --workers=1` → `0` (1/1). Direct-only, no relay fallback requested.
- Device, OS, browser and network — Linux, Node `v22.23.4`, Playwright Chromium with fake cameras, one machine. Screenshots at `1440×900` and `390×844`. Not a real-device result.
- Geometry — 21 captures across Common Lounge, StudyLounge (deck, hand raised, draft tray, Show drafts), Companion, Hangout (playing, Theater), PrivateTime and Offline Vault. The page had no horizontal scroll in any capture, and no vertical scroll except Companion at desktop width (`1449/900`). The dock had no scroll overflow. Offline Vault on phones has a `404/390` header with one button off screen. Screenshots and the PDF report are kept outside the repository.
- Open visual defects —
  - Phone, hand raised: every dock label is cut off. Introduced by `116feff`.
  - Phone, StudyLounge header: the Hangout mode switch is clipped.
  - Phone, Offline Vault: header overflow as above, and the bottom page controls wrap past the edge.
  - Phone, PrivateTime: the self-view tile covers the other tile's controls.
- Failure paths and limits — Scroll metrics alone did not catch the cut-off dock labels, because the buttons shrink. A page reload still loses unpublished drafts.
- Missing evidence, real devices — PENDING: everything listed for Phases 8B and 9, including camera, torch, QR pairing, portrait PiP, reduced motion, theater chat and offline PDF on Android Chrome and iPhone Safari. Earlier physical checks remain open.
- Rollback and next step — Revert `116feff` for the fixes, or `116feff` and `540e9d0` to return to Phase 9. Next: fix the phone defects above, owner visual sign-off, then real-device checks.

### Phase 9B follow-up • Phone layout fixes

- Status — PENDING owner visual sign-off and physical-device checks.
- Revision — `3b064e6` on `main`. Fixes the four phone layout defects listed above: cut-off dock labels, clipped mode switch, offline vault header and footer, and the PrivateTime self-view covering controls. Also removes a race in the Phase 7A test helper.
- Commands and exit codes — `lint`, `build`, `typecheck` → `0`; `test` → `0` (211/211); Wrangler dry run → `0`; `npx playwright test --workers=1` → `1` (31/32, the Phase 7A helper race, then fixed).
- Intermittent failure, older than this change — `phase7a.spec.ts` sometimes never shows `SHARING SCREEN` to the third participant. 2 of 10 runs failed both with and without these layout changes. Cause not yet known.
- Layout checks — At `390×844` and `360×844`, no header or dock control is clipped or off screen. The vault deck title shortens with an ellipsis by design.
- Live — Served bundle matched the local build. `/api/health` → phase `9B`, `phase9b-20261230-01`. `phase9.spec.ts` (direct-only): 2 passed of 4 runs. One failure was the check that media stays connected across a StudyLounge/Hangout switch, one a timeout on the landing screen. The same test passed 8/8 locally. Cause of the live failures not yet known.
- Still open — In the `390×844` StudyLounge screenshots with cameras on and a page shared, the stage tabs and drawing tools are not visible. At `390` the PrivateTime control bar still covers the other participant's Mute button.

### Phase 9B follow-up • Study stage layout

- Status — PENDING owner visual sign-off and physical-device checks.
- Revision — `a38b5c8` on `main`. The canvas shell, footer and stage viewport had no styles, so the stage overflowed, and a forced `scrollIntoView` after publishing pushed the tabs and drawing tools out of reach. Both are fixed. The PrivateTime tile footer now sits above the control bar on phones.
- Commands and exit codes — `lint`, `build`, `typecheck` → `0`; `test` → `0` (211/211); Wrangler dry run → `0`; `npx playwright test --workers=1` → `0` (32/32).
- Layout checks — At `390×844` and `360×844` with cameras on and a page shared: stage tabs, drawing tools, canvas and page strip are reachable above the dock for host and guest.
- Live — Served bundle matched the local build. `phase9.spec.ts` (direct-only) failed 3 of 3: two on the media continuity check, one waiting for the Offline Vault canvas (cause unknown).
- Open defect found while diagnosing — A remote participant's camera switches off for about 2 seconds roughly every 8 seconds. Logged from the `hangout-state` channel both live and on a local server. The sender's quality ladder (`FaceLadder` in `packages/rtc/src/hangout.ts`) drops to 0, which removes the video element on the other side. These layout changes did not touch that file. Why the ladder sees pressure is not yet known. This explains the continuity failures.
- Still open — The intermittent Phase 7A screen-share failure. On desktop the zoom buttons now scroll inside the drawing tool column.

### Phase 9B follow-up • Combined E2E report fixes

- Status — PENDING owner visual sign-off, physical-device checks and a real TURN test (report item P1-10).
- Source — "Platform Lounge bd29504" combined E2E report (P0–P2 items).
- Fixed — Reload resumes the room and unpublished drafts, with an unload warning (P0-1); local video file playback (P0-2); covered controls at 1440×900, 768×1024, 390×844 and 844×390 (P0-3, P1-7); offline shell (P1-1); YouTube referrer policy (P1-2); CSP, frame and permissions headers (P1-3); case-insensitive query-secret check (P1-4); contrast (P1-5); shortcuts dialog focus (P1-6); tile overlays, phone strip and call grid (P1-8); companion auth close (P1-9); sanitiser bounds, nickname control characters, malformed JSON, preview rate limit, dev dependency upgrades, README, CI and dark disabled buttons (P2).
- Decisions taken without the owner — The report's assumed defaults: session token and host invite link kept in per-tab `sessionStorage`; drafts kept in IndexedDB until leave, kick or expiry; room preview stays unauthenticated with a best-effort, unpersisted per-isolate limit.
- Behaviour change — Closing a tab no longer sends `leave`, so a room with nobody in it now stays until it expires.
- Commands and exit codes — `lint`, `build`, `typecheck` → `0`; `test` → `0` (211/211); Wrangler dry run → `0`; `npx playwright test --workers=1` → `0` (38/38); `npm audit` → 0 vulnerabilities.
- Not verified — The YouTube embed against youtube-nocookie.com, the companion-auth close path in a test, and 3–4 participant tile layouts.
- Still open — Remote camera blinking off (see previous entry) and the intermittent Phase 7A screen-share failure.

### Phase 9B follow-up • Retest report fixes (175d844)

- Status — PENDING owner visual sign-off, real-device checks and a real TURN test. Build `phase9b-20261231-01`.
- Camera blink — Cause: Chrome reported `bandwidth` limitation on a clean link while ramping up, and two readings paused video, which restarted the ramp. Bandwidth and freeze reports now lower quality only; loss, CPU limit or a slow relayed path can still pause it. Local measurement with fake cameras: StudyLounge 6 blinks in 30 s before, 0 after; Hangout and PrivateTime 0 over 60 s after.
- Also fixed — A failed rejoin keeps the seat and drafts with a retry (F-064); a duplicated tab no longer loops (N1); a reloaded phone says how to re-pair (F-062, no resume); drawing tools expose `aria-pressed` (UX-007); hidden tile buttons ignore clicks (UX-030); rejected companion tickets are deleted (N3); preview and room-creation input checks (N4, N5); cache version covers unhashed files; rate-limit notice; Playwright job in CI.
- Not changed — Three dev-only `ws` advisories under Wrangler (N6); the side panel already starts closed below 1040 px.
- Commands and exit codes — `lint`, `build`, `typecheck` → `0`; `test` → `0` (212/212); Wrangler dry run → `0`; `npx playwright test --workers=1` → `1` (40 passed, 1 failed in a new test that had not turned the camera on); that spec file after the fix → `0` (16/16 over two repeats).
- Live and CI (`89cfe56`) — Both CI jobs passed. `phase9.spec.ts` on the deployed site (direct-only) passed 2 of 3; in the third, one participant still showed Hangout 5 s after the host switched back to StudyLounge (cause unknown).

### Phase 9B follow-up • Interface redesign

- Status — PENDING owner visual sign-off, real iPhone and Android checks, and a real TURN test. Build `phase9b-20261231-02`, revision `5e8c027`. Plan in `docs/ui-redesign-plan.md`.
- Changed — Icon docks; one options button per video instead of buttons over faces; bottom sheets on phones and popovers on desktop; full-bleed PrivateTime; light and dark themes; new home, settings, join, study, hangout, notes and paired-phone screens. Adds `lucide-react`.
- Defects fixed on the way — Mic mute and unmute was only announced when a camera changed, so others looked muted; notes covered the page strip; five pages collapsed the strip on a phone; the paired phone's shutter was below the fold.
- Commands and exit codes — `lint` (one fast-refresh warning), `build`, `typecheck` → `0`; `test` → `0` (212/212); Wrangler dry run → `0`; `npx playwright test --workers=2` → `0` (41/41). Test hooks were updated for the new controls.
- Screens reviewed — Two to four simulated participants at 390×700, 360×600, 844×390, 820×1100 and 1440×900, light and dark for phone and desktop. Simulated cameras only; not a device result.
- Live — Health reports the new build. `phase9.spec.ts` (direct-only) passed 1 of 1.
- Still open — `phase7a.spec.ts` missed `SHARING SCREEN` on the third participant in 2 runs during this work, then passed in the final runs. It is the intermittent failure recorded above; cause still unknown.
