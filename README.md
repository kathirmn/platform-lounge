# Platform Lounge

Peer-to-peer rooms for studying, watching together and calling, for up to four people. No accounts.
The Cloudflare Worker and Durable Objects carry signaling only; pages, ink, chat and media travel between browsers.

## Run locally

```bash
npm ci
npm run dev:worker   # builds, then serves the app and API on http://127.0.0.1:8787
```

## Checks

```bash
npm run lint
npm run build        # before typecheck: packages are consumed from dist/
npm run typecheck
npm test
npx wrangler deploy --dry-run --config apps/worker/wrangler.jsonc
npx playwright test --workers=1
```

Against a deployed site, run only `tests/e2e/phase9.spec.ts` (direct connections only, so no metered relay is used).

## Privacy on this device

- After joining, the session is kept in this tab's `sessionStorage` so a reload returns to the room.
- Unpublished draft pages are kept in IndexedDB so they survive that reload.
- Both are removed on Leave or removal from the room; expired drafts are purged.

See `Antigravity-Phases.md` for the rules and `docs/phase-status.md` for evidence.
