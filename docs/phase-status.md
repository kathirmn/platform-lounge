# Platform Lounge • Phase status

All entries begin as pending. A phase may only be marked `PASS` after all required automated and physical/manual checks have recorded evidence.

## Phase checklist

- [ ] Phase 0 — Open a room from a shared link (`PENDING` — automated checks pass; awaiting public HTTPS deployment + real mobile WhatsApp/Chrome/Safari check)
- [ ] Phase 1 — Introduce peers over WebSockets
- [ ] Phase 2 — Make voice and page delivery reliable
- [ ] Phase 3 — Pair the phone as a private accessory
- [ ] Phase 4 — Turn the phone into a drawing pad
- [ ] Phase 5 — Connect four people and recover failures
- [ ] Phase 6 — Scan a set of pages and pilot the app
- [ ] Phase 7 — Expand only after repeat use

---

## Evidence log

### Phase 0 • Open a room from a shared link

- Status — PENDING
- Revision and files — Base commit `127fa90` (working tree changes, uncommitted):
  - Root workspace & tooling: `.nvmrc`, `.gitignore`, `package.json`, `package-lock.json`, `tsconfig.base.json`, `eslint.config.mjs`, `vitest.config.ts`, `playwright.config.ts`
  - Protocol package: `packages/protocol/package.json`, `packages/protocol/tsconfig.json`, `packages/protocol/src/invite.ts`, `packages/protocol/src/index.ts`, `packages/protocol/src/invite.test.ts`
  - Cloudflare Worker static host: `apps/worker/package.json`, `apps/worker/tsconfig.json`, `apps/worker/wrangler.jsonc`, `apps/worker/src/index.ts`, `apps/worker/.dev.vars.example`
  - Web frontend: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/public/_headers`, `apps/web/src/main.tsx`, `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `apps/web/src/lib/inAppBrowser.ts`, `apps/web/src/components/InAppBrowserBanner.tsx`, `apps/web/src/lib/inAppBrowser.test.ts`, `apps/web/src/App.test.tsx`
  - Tests & docs: `tests/unit/setup.ts`, `tests/e2e/phase0.spec.ts`, `docs/phase-status.md`
- Actual commands and exit codes —
  - `npm install` → exit `0`
  - `npm run lint` (`eslint .`) → exit `0`
  - `npm run typecheck` (`npm run typecheck --workspaces`) → exit `0`
  - `npm run test` (`vitest run`: 3 test files, 18/18 tests passed) → exit `0`
  - `npm run build` (`@platform-lounge/protocol` + `@platform-lounge/web` Vite production bundle to `apps/web/dist`) → exit `0`
  - `npm run test:e2e` (`playwright test` against built `apps/web/dist`: 4/4 tests passed) → exit `0`
  - `npx wrangler deploy --dry-run` (in `apps/worker`) → exit `0`
- Device, OS, browser and network — Automated checks ran on Linux x86_64 (Ubuntu 24.04 VM), Node `v22.23.5`, npm `12.2.2`, Playwright Chromium 161 (headless) against local `vite preview` (`127.0.0.1:4173`). Real mobile device (Android Chrome, iPhone Safari, WhatsApp in-app browser) over public HTTPS is **not yet tested** (simulation does not count as real device evidence).
- Expected outcome and observed result —
  - Landing (`/`) renders mobile-first entry screen with disabled "Start study room (available in Phase 1)" button, working "Preview guest invite link" preview action, zero console/page errors, and zero startup media calls (`getUserMedia` = 0, `enumerateDevices` = 0).
  - Guest deep link `/room/TEST42#<synthetic-token>` renders room code `TEST42`, plain-English privacy notice (direct IP visibility, no server storage, local downloads persist, muted by default), disabled Join button, survives full page reload with `#fragment` intact, and "Copy invite" copies the exact full URL including `#fragment`.
  - Simulated WhatsApp Android User-Agent displays the non-blocking "Open in Chrome" in-app browser banner while keeping "Copy invite" and "Continue anyway" functional.
  - Cloudflare Worker `wrangler.jsonc` configures `assets.directory: "../web/dist"` with `not_found_handling: "single-page-application"` and passes `--dry-run`.
- Privacy and failure-path checks —
  - Network request & console inspection in Playwright confirmed the synthetic fragment token never appeared in any outgoing HTTP request URL, request body, or console output across initial load and full reload.
  - Query-parameter secrets (`/room/TEST42?secret=...`) and extra path segments (`/room/TEST42/...`) are rejected by `parseInviteUrl()` and render an error view without echoing the secret.
  - Denied clipboard permissions (`NotAllowedError`) render an accessible `role="alert"` fallback error message and expand browser/permission help even when in-app browser detection did not trigger.
  - Zero clinical UI, patient fields, WebSockets, Durable Objects, WebRTC, or third-party analytics exist in the workspace.
  - `Referrer-Policy: no-referrer` and `X-Content-Type-Options: nosniff` are set in both `apps/web/public/_headers` and `apps/worker/src/index.ts`.
- Earlier phase regressions — None (Phase 0 is the initial phase; `teledentistry-platform` was not touched).
- Missing evidence or failing test —
  - Public HTTPS test deployment to Cloudflare Workers (`workers.dev`) has not been executed from this VM (requires Cloudflare account auth).
  - Real mobile verification on Android Chrome, iPhone Safari, and WhatsApp in-app browser over public HTTPS is still required before Phase 0 can be marked `PASS`.
  - Manual steps to complete Phase 0 verification:
    1. Build the workspace:
       ```bash
       npm install
       npm run build
       ```
    2. Authenticate Wrangler and deploy the Worker to a public HTTPS `workers.dev` URL:
       ```bash
       npx wrangler login
       npm run deploy --workspace=@platform-lounge/worker
       ```
    3. On a real phone, send a synthetic invite link `https://<your-worker>.workers.dev/room/TEST42#synthetic-test-token-01` via WhatsApp:
       - Tap the link inside WhatsApp: confirm the in-app browser banner appears with instructions to open in Chrome/Safari, and confirm **Copy invite** + **Continue anyway** both work.
       - Open the link directly in iPhone Safari and Android Chrome: confirm no mic/camera permission prompt appears, reload the page and confirm `/room/TEST42#<fragment>` survives reload, tap **Copy invite** and verify the pasted link retains the `#fragment`.
       - Inspect browser DevTools Network tab (or Cloudflare Worker logs) to confirm the synthetic `#fragment` never appears in any server request or log.
    4. Record the real device, OS, browser, network, and deployment URL results in this section and update Status to `PASS` and check off Phase 0 above.
- Rollback and next selectable step —
  - **Rollback**: Remove the untracked Phase 0 workspace files (`git clean -fd`) or revert the Phase 0 commit to return cleanly to `127fa90`. If deployed to Cloudflare, run `npx wrangler delete` from `apps/worker`.
  - **Next selectable step**: Complete the manual Cloudflare HTTPS deployment and real mobile WhatsApp/Chrome/Safari verification above to mark Phase 0 `PASS`. Do **not** start Phase 1 until Phase 0 is `PASS` in this log.
