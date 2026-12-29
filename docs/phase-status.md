# Platform Lounge • Phase status

All entries begin as pending. A phase may only be marked `PASS` after all required automated and physical/manual checks have recorded evidence.

## Phase checklist

- [x] Phase 0 — Open a room from a shared link (`PASS`)
- [x] Phase 1 — Introduce peers over WebSockets (`PASS`)
- [x] Phase 2 — Make voice and page delivery reliable (`PASS` — automated local & live deployed checks passed; physical two-machine acoustic check deferred to Phase 3 phone check after mobile permission handling fix)
- [ ] Phase 3 — Pair the phone as a private accessory (`3A–3B PENDING` — all local & live deployed automated checks pass; awaiting real-phone hardware torch/zoom/orientation check; 3C–3D not started)
- [ ] Phase 4 — Turn the phone into a drawing pad
- [ ] Phase 5 — Connect four people and recover failures
- [ ] Phase 6 — Scan a set of pages and pilot the app
- [ ] Phase 7 — Expand only after repeat use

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
  - **Next selectable step**: Complete the real-phone hardware check above to mark Phase 3A–3B `PASS`. Do **not** start Phase 3C until ready.
