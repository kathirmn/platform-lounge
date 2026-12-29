# Platform Lounge • Antigravity phase guide

Use this file in the separate consumer repository. The PDF is optional when implementing from this guide. The project launches Study Mode for two to four students. No calendar deadlines apply. Protocol timeouts and credential expiry settings below are runtime behavior.

## First task

> Read Antigravity-Phases.md. Implement Phase 0 only in this consumer workspace. Inspect the current files first and preserve existing work. Run the required checks. Record evidence in docs/phase-status.md and stop. Do not change teledentistry-platform or start Phase 1.

## Operating rules

- Implement only the selected phase or subphase. Read the last evidence entry and inspect existing code before editing. Preserve working files. Work against a test deployment and synthetic coursework.
- If no phase is selected, report the first unfinished prerequisite and wait for a phase selection. A passing phase does not authorize starting the next one.
- The suggested module paths are starting points. Follow the existing project conventions when equivalent modules exist. Keep the clinical repository read-only. Never copy secrets, patient data, audit routes, clinical UI or institutional synchronization.
- Use the project’s package manager and lockfile. In a clean project choose npm, document the Node version and add scripts for dev, lint, typecheck, test, test:e2e and build. Configure a test deployment without committing credentials.
- Keep the camera off and microphone muted at entry. Only a local user action may start capture. Never auto-unmute. Pairing must never request audio. Provide short notices for network address exposure, relayed traffic, page sharing and local downloads.
- Keep all room content on WebRTC media tracks and data channels. Never send images, free text, pins, drawings, PDF bytes or private answers through signaling. Do not implement cloud recording or a content database. Keep operational budget counters separate.
- Use PASS only when required checks have evidence. Use FAIL for a reproduced failure and PENDING for unverified requirements. Run available automated and physical checks. If a real device is unavailable, complete independent tests, provide exact steps to finish the missing check and stop at the current phase.
- Save a short entry to docs/phase-status.md after each task. Include commands, results, changed paths, risks, browser/device evidence, unresolved checks, rollback and the next selectable step. Never log invite secrets or raw network addresses. Never count a simulation as a real device result.

## Evidence template

```md
### Phase N • Short task name

- Status — PENDING
- Revision and files —
- Actual commands and exit codes —
- Device, OS, browser and network —
- Expected outcome and observed result —
- Privacy and failure-path checks —
- Earlier phase regressions —
- Missing evidence or failing test —
- Rollback and next selectable step —
```

## Phase status

All entries begin as pending. No product code or deployment is included with this plan.

- [ ] Phase 0 — Open a room from a shared link
- [ ] Phase 1 — Introduce peers over WebSockets
- [ ] Phase 2 — Make voice and page delivery reliable
- [ ] Phase 3 — Pair the phone as a private accessory
- [ ] Phase 4 — Turn the phone into a drawing pad
- [ ] Phase 5 — Connect four people and recover failures
- [ ] Phase 6 — Scan a set of pages and pilot the app
- [ ] Phase 7 — Expand only after repeat use

## Implementation briefs

Use the numbered briefs below individually. See the engineering appendix in this file for operational details.

## Phase 0 — Open a room from a shared link

> Implement Phase 0 only. Read the operating rules. Create the new consumer scaffold only in the designated consumer workspace. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Start with a safe public entry point and a separate consumer codebase. A student can open an invitation without granting microphone or camera access.

**Proposed work areas** — apps/web   •   apps/worker   •   packages/protocol   •   docs/phase-status.md

- **New workspace** — Create a clean Vite, React and TypeScript web app with a Cloudflare Worker serving static assets. Set up lint, type checking, unit tests, production build and browser smoke tests. Keep the clinical repository read-only.
- **Entry screen** — Offer “Start study room” and a link preview for guests. Keep the Join action clearly unavailable until signaling exists. Never display a fake connected state. Do not ask for permissions on page load.
- **In-app browsers** — When a messaging app likely embeds the page, explain how to open it in Chrome or Safari. Keep Copy invite and Continue available. Browser detection is imperfect. Handle failed permissions even when no banner appeared.
- **Deployment** — Use a public HTTPS test URL with an explicit SPA fallback for invite paths. Bundle assets, keep secrets in Worker bindings and document environment setup. Never put an invite secret in analytics or server logs.

**Verification**

Run a fresh install and production build. Open a test link through WhatsApp and directly in Safari and Chrome. Reload the deep link and exercise the copy option. Inspect network logs with a synthetic token.

Automate direct and embedded browser hints, no permission prompt on landing, a deep-link reload, copying the original invite and denied access. Test on a real mobile browser and a messaging app. Use a URL fragment for the invite secret and remove it from history once exchanged.

**Exit gate**

The public page survives a deep-link reload. A guest can reach a supported browser without losing the invite. No media request, clinical UI or credential appears on startup.

## Phase 1 — Introduce peers over WebSockets

> Implement Phase 1 only. Require Phase 0 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Build a small signaling service. A room knows who has joined and how to connect them. It never accepts study material.

**Proposed work areas** — packages/protocol   •   apps/worker/room   •   apps/web/signaling

- **Admission** — Create a random invite with at least 128 bits of entropy and an expiry. Exchange it securely for a scoped session. Make the creator host. A display code can locate a room but cannot authorize a join. Keep invite material out of URLs sent to servers.
- **Room lifecycle** — Route each room to one Durable Object. Use ctx.acceptWebSocket and serializeAttachment for compact role and connection metadata. Rebuild the active roster from accepted sockets on wake. Let room state disappear after everyone leaves.
- **Message rules** — Use versioned messages for admission, peer presence, offers, answers and ICE. Bind sender identity to the socket. Verify recipients are in the same room. Enforce size, rate and schema limits. Reject arbitrary forwarding, binary content, chat and page events.
- **Idle behavior** — Use native WebSockets and hibernation. Avoid periodic JavaScript timers and application heartbeat loops inside the object. Check expiry on traffic. Preserve protocol ping handling. Include a cold-start test and a reconnect path.

**Verification**

Join from two clients. Exercise role restoration across an observed hibernation and wake cycle. Submit an expired token, a cross-room message, a large frame and a fake snapshot. Verify rejection without echoing content.

Test one-time redemption and host authorization across two tabs and two devices. Reject unknown fields, oversized messages, wrong room IDs and fake senders. Verify sockets resume after object reinitialization and retrieve roles from ws.deserializeAttachment(). Never rely solely on in-memory maps for consumed tokens after wake.

**Exit gate**

Both clients exchange permitted signaling after wake. No study payload crosses the Worker. Record a wake trace or mark that check pending. An idle tab alone is insufficient proof.

## Phase 2 — Make voice and page delivery reliable

> Implement Phase 2 only. Require Phase 1 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Connect two students on a network where a direct path is available. Prove delivery before adding camera hardware or a group mesh.

**Proposed work areas** — packages/rtc   •   packages/transfer   •   apps/web/room

- **Connection** — Adapt the peer hook at commit 571adb4. Use one RTCPeerConnection per remote student, deterministic negotiation roles and trickled ICE. Start with direct host and STUN candidates. TURN arrives in Phase 5.
- **Voice** — Start muted with the camera off. Request the microphone only on tap. Prefer mono Opus at 24–40 kbps, echo cancellation and noise suppression when supported. Show permission recovery and an audio playback unlock action.
- **File transfer** — Use a reliable ordered data channel. Send a manifest with transfer ID, byte length, image type, chunk count and checksum. Split into 16 KiB chunks subject to the negotiated message limit. Pause for buffer backpressure. Reject oversized manifests.
- **Receipts** — Reassemble by sequence, check length and checksum, decode the image and acknowledge only after success. Show delivery per recipient. Deduplicate retries and clear abandoned buffers. Remove the Socket.IO image fallback completely.

**Verification**

Send a 1.5 MB synthetic image between real devices. Interrupt one transfer, corrupt a chunk in a test fixture and repeat an acknowledgment. Inspect the signaling trace. Confirm mute persists on reconnect.

Unit-test chunk boundaries, deduplication, checksums, explicit abort, backpressure, stale acknowledgments and bounded allocations. Use a second browser context for automation and two separate machines for actual sound and feedback checks.

**Exit gate**

Both peers can talk, see a correct delivery receipt and recover a failed transfer without duplicate images. The signaling endpoint receives no page bytes.

## Phase 3 — Pair the phone as a private accessory

> Implement Phase 3 only. Require Phase 2 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

The phone belongs to one student. Its owner can frame, light and capture a page from the laptop while the phone stays still.

**Proposed work areas** — apps/web/companion   •   packages/camera   •   packages/protocol/companion

- **3A  Pair** — Generate a single-use QR token bound to the owner and room. Expire it after five minutes. Confirm on both devices. Pair by one private WebRTC link with video only, no microphone or speaker. Restrict the phone to its owner. Allow one active companion per room in the pilot.
- **3B  Control** — Show a private preview. Send commands for shutter, torch, zoom and rotation. Advertise focus and exposure only if available. Let the phone operator authorize controls, pause capture and revoke pairing. Return actual settings and an error for unsupported commands.
- **3C  Capture** — Take the photo on the phone before network compression. Try takePhoto(), then grabFrame(), then a canvas drawn from local video. Preview a crop and optional Ink Boost. Keep the original until approved.
- **3D  Import** — Offer an explicit gallery or screenshot picker. Correct orientation, strip location metadata, validate decoded size and display the private draft. Keep “Use this phone” and “Choose photo” available to students without a laptop.

**Verification**

Pair a real phone. Try a replayed QR, a command from another participant, a duplicate shutter and an unsupported torch. Import a screenshot. Compare a faint equation with and without enhancement.

Test each 3A–3D checkpoint independently. Check both torch-supported and torch-absent cases, phone pause, revoke during capture, repeat QR use, duplicate shutter IDs, zoom clamping, rotated screenshot, blocked camera and a second student attempting to control the phone.

**Exit gate**

The owner captures or imports a readable page without echo. A classmate sees nothing before approval. Revoking the phone stops tracks and commands. The phone-only path works independently.

## Phase 4 — Turn the phone into a drawing pad

> Implement Phase 4 only. Require Phase 3 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Make shared pointing the default. Start a private answer round only when the group asks for one. Export an approved correction directly on each device.

**Proposed work areas** — apps/web/canvas   •   packages/ink   •   packages/export

- **4A  Shared page** — Freeze an approved crop. Store its stable ID, orientation, dimensions and revision. Each viewer can zoom independently. Map pointers to the source image, excluding letterboxing. Support live circles, a fading pointer, highlighter and undo.
- **4B  Sketch pad** — Switch the paired phone from camera to the approved page. Turn off torch and suspend capture. One finger draws and two fingers navigate. The owner relays validated strokes under their own participant ID. Do not expose a second room identity.
- **4C  Blind Pin** — Offer a separate optional round. Keep guesses and line numbers on each participant’s primary device. Send readiness only. The host triggers reveal after everyone answers or passes. Pause public ink while guessing. Never publish a private stroke by accident.
- **4D  Local PDF** — Render the approved crop, final ink and one-sentence correction. Let the group mark an answer unresolved. Preview before saving. Exclude raw guesses, names, links, private drafts, clinical fields and location metadata.

**Verification**

On a laptop, phone and second student device, circle the same symbol at different zoom levels. Rotate the phone. Inspect traffic before reveal, undo a correction, then open the saved PDF offline.

Test one-finger ink, two-finger navigation, independent zoom, rotation, shared highlighter, interrupted stroke, early reveal rejection and a disconnected guesser. Inspect decoded messages in controlled test fixtures for accidental pre-reveal answers. Open a saved PDF offline.

**Exit gate**

The phone works as a touch tablet. Marks stay attached to the correct symbol. A normal explanation needs no quiz. An optional blind round reveals only on command, and the final PDF matches the approved page.

## Phase 5 — Connect four people and recover failures

> Implement Phase 5 only. Require Phase 4 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Optimize each peer connection independently. Prefer direct routes, improve local quality automatically and issue TURN credentials only when a particular link needs them.

**Proposed work areas** — packages/rtc/mesh   •   apps/worker/turn   •   apps/worker/budget

- **5A  Group delivery** — Cap the room at four students, six student links and one optional owner-to-phone link. The owner distributes an approved still once to each friend. Maintain separate receipt and retry states. Avoid sending the live preview to the whole group.
- **5B  LAN Turbo** — Inspect selected candidate pairs and quality samples every two seconds. Mark likely local links only when supported by evidence. Recheck after handoffs. Reduce faces before sacrificing voice or page detail.
- **5C  TURN** — For a failed Auto pair, request temporary credentials through authenticated signaling. Update only that connection and restart ICE through the designated offerer. Use actual connection tests to tune the initial eight-second grace window.
- **5D  Budget** — Serialize new grants and renewals in a separate account-wide budget object. Enforce both a grant count and an egress threshold. Apply room and requester limits. Deny issuance on missing usage. Never interrupt healthy direct links.

**Verification**

Connect four students plus one paired phone. Force one specific pair to require a relay in a test environment. Confirm five direct links stay healthy. Test redacted stats, concurrent grant requests, a denied renewal and an exhausted budget.

Exercise all six student links plus the paired accessory. Simulate an unavailable route on just one pair, a room with mixed local and internet routes, missing candidate stats, ambiguous VPN routes, shared egress exhaustion, 100 simultaneous grant requests near the ceiling and a renewed session.

**Exit gate**

All six student links pass voice and page checks. A failed link recovers or displays an actionable error. No secrets leak and neither a stale meter nor an exhausted budget can mint another credential.

## Phase 6 — Scan a set of pages and pilot the app

> Implement Phase 6 only. Require Phase 5 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Finish the workflows students can demonstrate on their own. Keep live desk video optional and keep the frozen page as the low-data default.

**Proposed work areas** — apps/web/deck   •   apps/web/desk-camera   •   tests/devices   •   docs/pilot

- **6A  Batch scan** — Capture two to five pages in sequence. Give each page its own thumbnail, crop, rotation, filter, receipt and ink layer. Retake, reorder or remove before publishing. Export approved pages in order. Keep viewers’ zoom and page selection independent.
- **6B  Live desk** — Offer explicit Start live and Stop controls. Target 1080p at 5–10 fps with a detail hint for a circuit or lab setup. Prioritize one featured stream. Step down or freeze on heat, loss or weak upload. Explain that fast blinking may be missed.
- **6C  Recovery** — Keep approved pages in memory over brief interruptions. Test Android Chrome, iPhone Safari and desktop browsers, camera denial, backgrounding, Wi-Fi to mobile handoff and rejoin. Discard stale commands. Never resume camera or unmute without permission.
- **6D  Pilot** — Rehearse with three friend groups. Fix blockers before inviting 10–12 campus groups. Compare with their usual tools and track voluntary repeat use. Keep only consented, coarse research outcomes.

**Verification**

Retake the middle page in a five-page stack. Disconnect a recipient and recover just their missing pages. Open the final PDF offline. Share a hardware view, then stop and verify no video continues.

Test on Android Chrome, iPhone Safari and a laptop browser. Include Wi-Fi and mobile data, denied permission, browser backgrounding, replacing a page, closing a deck, switching to sketch while live and a missing recipient. Confirm the study pilot outcomes in the appendix.

**Exit gate**

Students complete the full workflow on supported real devices. No critical privacy, data loss or budget defect remains. Document pilot evidence separately from the technical pass. Expansion still needs repeat-use evidence.

## Phase 7 — Expand only after repeat use

> Implement Phase 7 only. Require Phase 6 PASS in the evidence log before starting. Run its checks, update docs/phase-status.md and stop. Keep later features out of this change.

Keep free study rooms intact. Unlock one optional experiment only when the same groups return independently and a real customer problem is documented.

**Proposed work areas** — docs/experiments   •   one isolated feature flag per approved experiment

- **Trigger** — Use the pilot decision rules in the pilot appendix. If the threshold is missed, improve the largest measured problem in Phases 3–6. Do not begin new paid features or a social product by default.
- **Tutor licensing** — First candidate for an experiment. Offer an embeddable camera, touch ink and PDF workflow to tutors. Test ₹999 per tutor per month as an interview price. Measure self-service onboarding and paid renewal before expanding.
- **AI study packs** — Alternative experiment. Test ₹49 per approved pack of flashcards or practice problems. Require separate consent before sharing selected pages. Never place a long-lived provider key in browser code. A BYO-key option needs a user-controlled backend.
- **Other paths** — A prepaid 25+ person workshop needs separately budgeted SFU usage. A future Hangout product can prioritize authorized embeds and desktop game sharing. Neither belongs in the free study launch. Standalone 1v1 calling stays out.

**Verification**

Choose one hypothesis. Record demand, unit costs, data disclosures and rollback. Compare with the existing free experience. If tutoring is selected, require two paid trials and a renewal before scaling.

No code until the pilot evidence and a specific experiment are approved. Test only the selected experiment behind a flag. Verify that disabling the flag restores the complete free core and preserves user control over every export.

**Exit gate**

Proceed only if value survives a real purchase or a defined usage test, variable costs are covered and the free room still passes regression tests. Otherwise disable the experiment.

## Engineering appendix

### Phase 3 • Owner and camera protocol

- Use a pairing secret separate from the room invite, scoped to one owner, one companion and one pairing generation. Redeem atomically. Reject stale generations after revocation or re-pairing. Use a fresh invite if session authority cannot be recovered. Disable controls as soon as the link closes.
- Use an ordered owner-only channel for capabilities, shutter, torch, zoom and result messages. Each request carries a unique ID, pair generation and explicit target value. The phone validates the owner, checks the active camera and replies with applied, unsupported, unconfirmed or failed. Accept only known operations. Never queue a shutter for offline replay.
- Treat torch and zoom as capabilities detected at runtime. Use getCapabilities(), applyConstraints() and getSettings() where available. Clamp ranges and coalesce slider updates. Rotate the derivative locally. Set torch off before suspending or releasing capture. Pause when backgrounded.
- Keep camera controls private. Capture on the phone using takePhoto(), then grabFrame(), then a locally drawn canvas. A camera Blob is not guaranteed raw or lossless. Decode and re-encode an approved derivative to remove location metadata. Keep full originals in local memory only while needed. Provide an original-view toggle for comparing Ink Boost with the original.
- Send only the private preview or draft to the owner. Publish only on confirmation. Prefer a 0.5 MB crop and bound a shared derivative at 2 MB for the pilot. Validate dimensions before allocating large decode buffers. Reject malformed input. Provide a local picker fallback if the browser cannot decode the source format.
- Optional enhancement after the base gate passes — a classmate can box a region and request more detail. The owner approves the precise crop before a higher-resolution derivative is sent. Never release the full original automatically.

### Phase 4 • Ink and answer protocol

- Bind every event to a room epoch, page ID and page revision. Deduplicate stroke IDs. Store normalized image coordinates after reversing pan, rotation, scaling and letterboxing. A center-left point in an 800 × 800 viewport containing a centered 1,200 × 800 image at (200,400) must map to (0.25,0.50).
- Use short-lived movement updates for the pointer and a reliable final message for completed strokes. The owner sends accepted companion strokes to the class under the owner’s identity. Sketch mode must stop camera forwarding before displaying a page.
- A normal discussion opens directly into shared ink. Blind Pin is opt-in. Use a fresh round ID, lock public drawing and keep all answers on primary devices. Exchange only ready or pass flags before a valid host reveal. Present missing answers explicitly. Clear stale private state on a retake.
- Include only approved pages and ink in the local PDF. Never include credentials, member names, raw guesses or private draft layers. Revoke object URLs and release bitmap buffers after use.

### Phase 5 • Network and budget rules

- No offline local coordinator or custom certificates. Use public HTTPS and WSS. Auto tries host and STUN first. Resolve each selectedCandidatePairId using getStats(). Hide the local hint if evidence is missing, mixed, relayed or ambiguous. A host-host pair alone is not proof of a physical LAN. Recheck on route changes.
- With compatible local host evidence and healthy measurements, label the link Direct Local (Low Data) with a likely-local explanation. A hotspot or a public signaling service may still use data. Start preview at 720p and 10–15 fps, then test 1080p at 15–24 fps. Raise quality only after a sustained healthy interval. Protect voice first.
- Issue TURN credentials only for the authorized failing connection in Auto. Keep the provider key inside the Worker. Use an initial eight-second no-route window or an explicit ICE failure. Call setConfiguration then restartIce on that pair with a single offerer. Do not disrupt healthy direct paths.
- Start with two-hour TTLs and validate relay-only renewal before expiry. Count every issued credential and renewal. Enforce an initial maximum of 100 grants per provider billing period, a separate rate limit by room and requester, and a global off switch. Use an atomic and idempotent budget reservation before provider calls.
- Reconcile provider-reported TURN egress, all shared SFU usage, outstanding unmetered grant exposure and concurrent reservations without double-counting. Warn at 750 GB. Restrict to eligible renewals at 850 GB. Reject all requests that reach 900 GB or the grant limit. Reject on missing or stale readings. Keep direct sessions operational. Never store room content in the budget ledger.
- No grant-count ceiling guarantees a zero bill. A 1,000 GB shared monthly allowance and delayed metrics leave possible overages. If any metered charge is unacceptable and a provider hard stop cannot be verified, disable metered issuance. Test with a fake provider before any live grant.

### Pilot appendix • Phases 6–7

- Use three rehearsal groups, then 10–12 distinct groups. Compare two similar synthetic problems in alternating order against the group’s usual app. Measure from invitation to an accurate, saved correction. Count abandoned attempts as failures.
- Require at least 75% activation, two thirds of groups faster with no accuracy loss, four of five eligible independent phone attempts successful, one third returning twice voluntarily and at least three former guests hosting. Round thresholds up. Keep outcomes pending if there is no observation opportunity.
- Preserve anonymous, consented outcomes only. Free core study rooms stay available regardless of expansion decisions. No standalone personal calling app and no entertainment or payments in Phases 0–6.

## Source map

Read the pinned code for behavior and extract only the reusable portions. Never modify the source repository or copy its configuration.

- [QR pairing, capabilities and camera controls](https://github.com/kathirmn/teledentistry-platform/blob/571adb4fcc06d14a09a55a2ffbe9eed1a02e353a/src/app/room/%5BroomId%5D/mobile/page.tsx)
- [Snapshot chunks and capture fallback](https://github.com/kathirmn/teledentistry-platform/blob/571adb4fcc06d14a09a55a2ffbe9eed1a02e353a/src/lib/webrtc/snapshot-transfer.ts)
- [Peer connection, refresh and legacy fallback to remove](https://github.com/kathirmn/teledentistry-platform/blob/571adb4fcc06d14a09a55a2ffbe9eed1a02e353a/src/hooks/useWebRTC.ts)
- [Quality monitoring](https://github.com/kathirmn/teledentistry-platform/blob/571adb4fcc06d14a09a55a2ffbe9eed1a02e353a/src/hooks/useBandwidthMonitor.ts)
- [ICE provider pattern](https://github.com/kathirmn/teledentistry-platform/blob/571adb4fcc06d14a09a55a2ffbe9eed1a02e353a/server/ice.js)
- [PDF export call site](https://github.com/kathirmn/teledentistry-platform/blob/571adb4fcc06d14a09a55a2ffbe9eed1a02e353a/src/app/room/%5BroomId%5D/page.tsx)

## Primary documentation

- [Cloudflare — Workers Free requests, CPU and static assets](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare — Durable Objects pricing and free-tier restrictions](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Cloudflare — WebSocket hibernation and room state](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [MDN — Camera track capabilities](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/getCapabilities)
- [MDN — Selected ICE candidate pair in transport statistics](https://developer.mozilla.org/en-US/docs/Web/API/RTCTransportStats/selectedCandidatePairId)
- [MDN — Applying camera constraints](https://developer.mozilla.org/en-US/docs/Web/API/MediaStreamTrack/applyConstraints)
- [MDN — Updating servers with setConfiguration and ICE restart](https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/setConfiguration)
- [Cloudflare — Generate short-lived TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
- [MDN — Capturing a still image as a Blob](https://developer.mozilla.org/en-US/docs/Web/API/ImageCapture/takePhoto)
- [Cloudflare — TURN FAQ, STUN availability and billing scope](https://developers.cloudflare.com/realtime/turn/faq/)
- [WebKit — Image Capture API support in Safari 18.4](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/)
- [Cloudflare — Hibernation conditions and object lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
- [Cloudflare — Realtime pricing and shared TURN / SFU allowance](https://developers.cloudflare.com/realtime/sfu/platform/pricing/)
- [Cloudflare — GraphQL TURN analytics and egress counters](https://developers.cloudflare.com/realtime/turn/analytics/)
- [Cloudflare Billing — Scope of spend limits and enforcement delays](https://developers.cloudflare.com/billing/manage/spend-management/)
- [MDN — WebRTC data channels, buffering and message sizes](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels)
