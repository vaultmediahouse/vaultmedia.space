# Decision records

Short records of choices that are not obvious from the code. Newest last. Format: context → decision → why → consequences.

## D-001 Stack: Next.js 16 App Router + PostgreSQL + Drizzle (25 Nov 2026)
PRD §13 suggests Next.js, Node backend, PostgreSQL. One Next.js app with Server Actions and Route Handlers serves both the UI and the API, so there is no separate backend to deploy. Drizzle ORM gives typed SQL and plain SQL migrations (`drizzle/`). Works with any Postgres: local, Supabase, Neon.

## D-002 Custom username/password auth, not a hosted auth provider (25 Nov 2026)
PRD §7A requires: no public signup, Admin-created usernames, temporary passwords, forced change at first login, bcrypt, rate limiting, idle timeout. Hosted providers are email-first and built around self-signup. A small in-house implementation (`src/lib/auth.ts`) matches the PRD exactly. Sessions are server-side rows; the cookie holds a random token and only its SHA-256 is stored. Trade-off: we own security maintenance; keep it small and audited.

## D-003 Money as integer paise (25 Nov 2026)
Avoids floating-point rounding in totals and GST. UI converts with `src/lib/money.ts`.

## D-004 Billing week = Monday 00:00 IST to Sunday cut-off (default 20:00 IST) (25 Nov 2026)
IST has no daylight saving, so a fixed +05:30 offset is exact (`src/lib/week.ts`). An item counts in the week in which it became billable: Work Items at `accepted_at`, leads at `billableSince()`. Anything missed earlier is caught up on the next invoice. One invoice per client per week (unique index) makes the job idempotent.

## D-005 When a lead becomes billable (25 Nov 2026)
PRD §2.2 allows the client 48 h to mark a lead Fake/Wrong Number. Decision: a qualified lead becomes billable at the earlier of (a) the client marking it Contacted/Interested/Converted within the window, or (b) the window closing with no Fake/Wrong mark. A Fake/Wrong mark after 48 h is recorded but does not remove the lead from billing. Leads still inside the window at the cut-off roll into next week. Leads are billed directly as one invoice line ("Interested leads × N"), not via a Lead-batch Work Item, because PRD §2.4 bills "as many as given".

## D-006 Markdown editor with live preview instead of a WYSIWYG rich-text editor (25 Nov 2026)
PRD §7 says "rich-text editor". Markdown keeps documents diffable, versionable as plain text, safe (raw HTML is escaped) and easy to render to PDF. Trade-off: less familiar for non-technical editing. Revisit if Chief finds it awkward.

## D-007 PDF via @react-pdf/renderer, not headless Chrome (25 Nov 2026)
Pure Node, small, works on serverless. Built-in fonts lack the ₹ glyph; solved by D-018.

## D-008 Paid revisions are separate Work Items (25 Nov 2026)
A revision beyond the free limit creates a "Extra revision" Work Item already approved by the client (their request) and waiting for Admin approval. Keeps the dual-approval rule intact and makes the charge visible on the invoice.

## D-009 "Pause new creatives" when an invoice is overdue (25 Nov 2026)
Implemented as: client users cannot create new Work Items while any invoice is past its due date and unpaid. Admin is not blocked (they decide case by case). A banner explains it to the client.

## D-010 Auto-accept runs lazily and from the daily cron (25 Nov 2026)
No background worker. `runAutoAccept()` runs on dashboard/billing loads and in `/api/cron/daily`. Auto-accepted items get `accepted_at` = delivery time + window, so they land in the correct billing week even if the job runs late.

## D-011 Local-disk file storage behind a small interface (25 Nov 2026)
`src/lib/storage.ts` is the only module that touches files; downloads use HMAC-signed expiring URLs. Local disk is enough for development and a VPS. Superseded in part by D-013 (Vercel Blob driver added). Uploads are capped at 4 MB; larger creatives are shared as links (Drive/Canva/WeTransfer).

## D-012 Repository is public — PRD and pricing (25 Nov 2026)
`vaultmediahouse/vaultmedia.space` is a public GitHub repo. `docs/PRD.md` contains the rate card and the first client's description. No secrets are committed (`.env*` is gitignored except `.env.example`). Chief chose to push to the public repo on 25 Nov 2026, so the PRD is public. Making the repo private later is still possible but the content may already be cached.

## D-013 Vercel Blob (private) as the production file store (25 Nov 2026)
Vercel functions have no persistent disk. `src/lib/storage.ts` now picks a driver at runtime: private Vercel Blob when `BLOB_READ_WRITE_TOKEN` or `BLOB_STORE_ID` is set, local disk otherwise. Blobs are private and never linked directly; `/api/files/[key]` checks the HMAC-signed, expiring link and streams the blob server-side, so the access model is identical on both drivers. Keys are stored under `vmh-uploads/<key>`. Existing local files are not migrated automatically (none exist in production yet).

## D-015 Lazy database connection and accepted database URL names (25 Nov 2026)
The first Vercel deployment failed. `src/db/index.ts` created the pool at import and threw when `DATABASE_URL` was missing, which breaks `next build` page-data collection; and Marketplace Postgres integrations may set `POSTGRES_URL` etc. instead of `DATABASE_URL`. Now `db` is a proxy that opens the pool on first use, and `src/db/url.ts` resolves the URL from a fixed list of names (app: pooled first; migrations: direct first). A missing URL still fails the deploy at the migrate step, on purpose: deploying without tables would give a broken site.

## D-016 Admin may choose a client's first password (25 Nov 2026)
Chief asked to create a client with an ID and password and hand them over. The Create login form takes an optional password (same strength rule as user-chosen passwords: 10+ chars, letters and a number). It is still marked temporary, so the client must set their own at first sign-in; generated passwords stay the default.

## D-017 Vercel resources: Neon (Singapore), separate Preview DB, functions in sin1 (26 Nov 2026)
- Production database: Neon `vmh-prod` (free plan, region `sin1`, Neon Auth off — the portal has its own logins), connected to the **Production** environment only.
- Preview database: a separate Neon `vmh-preview` (same settings), connected to **Preview** only, so preview builds' migrations never touch production (D-014).
- Files: private Blob store `vmh-files` (region `sin1`), connected to Production and Preview (sets `BLOB_READ_WRITE_TOKEN`). Preview uploads land in the same store under random keys; acceptable for now.
- `vercel.json` `"framework": "nextjs"`: the project had been created with no framework preset, so Vercel built the app but served only static files (404 on every route). Set on the project and pinned in `vercel.json` so it cannot drift.
- `vercel.json` `regions: ["sin1"]`: functions run next to the database (Vercel's default `iad1` would add a US round trip to every query). Singapore is the closest region to India that both Neon and Vercel offer.
- Secrets (`APP_SECRET`, `CRON_SECRET`) are generated per environment with `openssl rand -hex 32` piped into `vercel env add … --sensitive`, never printed. Values imported from `.env.local` were removed (they pointed at localhost and included the exposed `CRON_SECRET`).

## D-018 ₹ in PDFs via a Noto Sans fallback font (26 Nov 2026)
Helvetica (built into PDF readers, no embedding) stays the text font; a Noto Sans **latin-ext** subset (regular, bold, italic; ~80 KB each, SIL Open Font License, copied from the `@fontsource/noto-sans` 5.3.0 npm package with its licence into `src/server/fonts/`) is registered as `NotoRupee` and listed second in the font stack. react-pdf takes each character from the first font that has it, so only "₹" (and rare accented letters) come from Noto; the embedded subset is tiny (an invoice PDF is ~6 KB). Bold/italic are expressed as `fontWeight`/`fontStyle` so both fonts switch together. The files are read from disk, so `next.config.ts` adds them to the PDF routes with `outputFileTracingIncludes`. Negative amounts use an ASCII hyphen ("-₹500") because neither font has U+2212.

## D-019 Invoice adjustment lines (26 Nov 2026)
`invoice_lines.kind = 'adjustment'` (already in the schema) is now used: Admin adds a charge or discount (qty 1, amount = ±paise) on the invoice page; subtotal, GST (same rate as the invoice) and total are recalculated in one transaction with a row lock. Allowed only while the invoice status is `sent` — once the client submits a payment reference or it is paid/void, the amount is frozen so nobody pays a total that later changes. The total cannot go below zero. Only adjustment lines can be removed. The client gets an in-app notification. Chosen over a separate "credit note" model for simplicity at this scale.

## D-020 Lead personal-data retention (26 Nov 2026)
The DPA template promises deletion after 12 months. Setting `leadRetentionMonths` (default 12, 0 = off) drives `runLeadRetention()` in the daily job: leads with `received_at` older than the cutoff get `name = '[erased]'`, phone/answers cleared. Rows are **anonymised, not deleted**, so invoices, reports and counts stay consistent (same approach as the manual "Erase data" for invoiced leads). One audit entry per run with the count.

## D-021 Uploaded documents alongside Markdown ones (26 Nov 2026)
Chief wants to use his own prepared agreements. `documents.format` is `markdown` (portal editor, rendered to PDF by react-pdf) or `file` (an uploaded PDF/DOC/DOCX in `file_key`/`file_name`/`file_mime`, stored through `src/lib/storage.ts` like other uploads, ≤ 4 MB because of the function body limit). Same lifecycle, e-acceptance and versioning as text documents (one `reviseDocument()` path): edits/replacements on draft or sent docs happen in place and drop back to draft; on an accepted doc they create the next version. The download route serves the original file via a 5-minute signed link. PDFs are shown inline in an iframe of the signed link, which needed `X-Frame-Options: SAMEORIGIN` (cross-site framing is still blocked). Word files cannot be previewed in the browser, so they are download-only. Not chosen: converting Word to PDF on upload (needs LibreOffice, not available on Vercel functions).

## D-022 Per-client document list; clients never see unsent documents (26 Nov 2026)
`clients.doc_types` (array of `doc_type`, default all five) says which documents apply to a client; edited in Settings → Documents per client (one form for all clients). `requiredDocsStatus()` returns only those types, so every checklist, progress count and the Contract + SOW work block use the same list (a type that does not apply can't block work). The client portal filters the checklist to sent/accepted, so "not created" and draft documents are visible only to Admin, who gets a "Still to send" list.

## D-014 Vercel deployment: path schedule + migrations in `vercel-build` (25 Nov 2026)
- The daily job is a Vercel **path** schedule (`vercel.json`, 09:00 Asia/Kolkata, GET `/api/cron/daily`) protected by `CRON_SECRET`, not a private `function` target. Reasons: the route already exists and also serves VPS/crontab hosting, and the Next.js function output path for a `function` target could not be verified without a linked project. Trade-off: the route is public and relies on the secret. Possible later move to a `function` target with `handleSchedule` (keep the schedule name `daily-billing`).
- `npm run vercel-build` = `drizzle-kit migrate && next build`, so every deployment applies pending migrations to its `DATABASE_URL` before building. Consequence: **Preview deployments must use a separate database** (or a Neon branch), otherwise a preview build migrates production.

## D-023 Security fixes from the 29 Nov 2026 review (3 Dec 2026, v0.4.1)
Context: the portal becomes the client dashboard for Prospectzy Maxx clients, so outside data (e.g. a Maxx enquiry's business name) will flow into documents, and real clients will log in. A read-only review (`~/Documents/maxx/docs/PORTAL_REVIEW.md`) found seven issues; each was confirmed in the code before fixing.
1. **XSS in documents (High).** `src/lib/markdown.ts` output link text raw and did not escape quotes in attributes, so `[<img src=x onerror=…>](https://a)` ran script on both portals. Now link text is rendered from its tokens (same escaping as other text), every attribute escapes `& < > " '`, protocol-relative links are refused, images need http(s). Template variables are inserted as literal text (`escapeMarkdown` in `renderTemplate`), so a client name can never become a link or markup. Kept `marked` + escaping rather than adding an HTML sanitiser: the editor preview renders in the browser and the server, and a sanitiser for both (DOMPurify + jsdom) is heavy; 15 attack payloads are pinned in tests instead.
2. **Lead webhook (Medium).** Was an `APP_SECRET`-derived token in the URL (could not rotate without breaking all file links), no rate limit, 500 leads a call silently cut. Now a **per-client random key** (`vmhk_…`, 256 bits), shown once, stored as sha256 in `clients.lead_webhook_key_hash`, sent in `X-Webhook-Key` (or `Authorization: Bearer`). Keys in the URL are refused. Limits: 50 leads per call (larger batches refused whole), 30 calls/minute and 1,000 webhook leads/day per client, 20 failed key checks per IP per 10 minutes. **Breaking:** old webhook URLs stop working; Admin makes a key on the client page. No client had a webhook set up on 3 Dec 2026 (no real clients yet).
3. **Admin two-step sign-in (Medium).** TOTP (RFC 6238, own ~100-line implementation in `src/lib/totp.ts`, tested against the RFC vectors; no library needed). **Required for every admin**: an admin session without it reaches only `/setup-2fa` (and `/change-password`); `getCurrentUser()` returns null for it, so API routes refuse it too. The secret is encrypted at rest (AES-256-GCM, key from `APP_SECRET` via HKDF): a DB leak alone does not reveal it; rotating `APP_SECRET` means admins set 2FA up again. Codes can't be reused (`totp_last_step`), ±30 s drift allowed. 8 one-time recovery codes (sha256-stored, regenerable in Settings). Lost phone and codes → `scripts/reset-admin-2fa.ts` (RUNBOOK). The password step sets a 5-minute signed cookie; the session starts only after the code. QR code via the `qrcode` npm package (MIT). Client logins: not offered yet. Staff roles (second admin, sales/ops): not done, separate feature.
4. **Open redirect after sign-in (Medium).** `next=/\evil.example` passed the old check (`startsWith("/") && !startsWith("//")`) and browsers treat `\` as `/`. `src/lib/safe-redirect.ts` refuses backslashes, control characters and anything that resolves to another origin.
5. **Database TLS (Medium).** The pool passed `rejectUnauthorized: false`. In practice pg 8.x overrode it (it treats `sslmode=require` in the URL as verify-full, and URL settings win), so production was already verifying Neon's certificate, but pg 9 changes `require` to "encrypt, don't check". `poolConnection()` in `src/db/url.ts` now rewrites any TLS mode to `sslmode=verify-full` with `rejectUnauthorized: true`, for the app and for migrations. Neon's certificate is publicly trusted, so no CA file is needed.
6. **Uploads before the permission check (Low).** Work-item attachments and signed-PDF uploads were stored, then checked. Now `assertCanAttach()` / `assertCanAccept()` run first, then a per-user limit (30 uploads / 10 min), then storage.
7. **Lockout griefing (Low).** 5 failures for a username from anywhere locked it, so anyone could lock a client out. Now 5 failures for the same username from the same IP, or 20 from one IP across usernames, per 15 minutes. Relies on Vercel's own `x-forwarded-for` (clients cannot spoof it there; on a VPS the reverse proxy must set it). Trade-off: an attacker with many IPs gets 5 guesses per IP per 15 min; bcrypt, the 10-character password rule and admin 2FA cover that.
Rate limits live in one new table, `rate_limit_events` (bucket + time), pruned after 2 days by the daily job; no Redis/KV needed at this scale. Migration `0002_security_hardening` is additive only.
Side effect fixed: PDF and CSV routes used `getCurrentUser()` and so worked before a forced password change (review item 8); they now refuse until the password is changed.
Deferred (review item 8, info): void invoices still downloadable by the client; no Content-Security-Policy header. Small, separate change.
