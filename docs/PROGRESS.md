# Progress — what is built, what is not

Last updated: 3 Dec 2026. Status of every PRD section ([PRD.md](PRD.md)). Legend: ✅ built and tested · 🟡 partly built · ⬜ not built.

## Summary

Phase 1 (MVP) is complete, plus most of Phase 2. **Live since 26 Nov 2026 at https://www.vaultmedia.space** (v0.3.0; Vercel project `vaultmedia.space`, Neon Postgres in Singapore, private Blob store; see RUNBOOK "Current Vercel setup"). No real client data entered yet; Chief's first production sign-in and Settings (UPI/bank/GST) are the next steps. Code is on `main` of the **public** repo `vaultmediahouse/vaultmedia.space` (D-012).

## PRD §15 acceptance criteria

| Criterion | Status | Evidence |
| --- | --- | --- |
| A client cannot see another client's data | ✅ | Every client page filters by the session's `client_id`; services re-check (`load()` in `src/server/work-items.ts`, `loadFor()` in documents, invoice/lead checks). Integration test "clients cannot see or act on another client's items" + invoice/doc isolation asserts. |
| No Sanctioned without both approvals; post-sanction qty/rate edit resets approvals | ✅ | `src/lib/workflow.ts` (unit tests) + integration tests. Approve buttons also carry the terms the user saw; a mismatch is refused. |
| Weekly invoice includes only Accepted items and approved qualified leads; totals match export | ✅ | `src/server/billing.ts`; integration test checks lines, GST, idempotency, cut-off roll-over. Verified in browser: invoice ₹1,600 = ledger CSV ₹1,600. |
| Document shows Viewed and Accepted with timestamps; locked after acceptance | ✅ | `src/server/documents.ts`; integration test; editing an accepted doc creates v2 and leaves v1 untouched. |
| Admin creates a client login + copyable message in under a minute | ✅ | Client page → "Create login" → message with WhatsApp/Telegram buttons. Verified in browser. |

## By PRD section

| § | Feature | Status | Notes |
| --- | --- | --- | --- |
| 2.1 | Rate card (image, video, lead, extra revision, setup fee) | ✅ | Per client (`rate_cards`), defaults in Settings. Setup fee is stored and used in the Deposit template; it is not auto-invoiced (add a manual "other" Work Item if billing it through the weekly cycle). |
| 2.2 | Qualified lead rules | ✅ | `src/lib/lead-rules.ts`. Phone validation is for Indian mobiles (10 digits starting 6–9). |
| 2.3 | Weekly cycle, Sunday 8 PM IST cut-off, Monday invoice, 3-day window, Thursday reminder + pause | ✅ | Daily cron `/api/cron/daily` (must be scheduled at deploy). "Pause" = clients cannot create new requests while an invoice is overdue; Admin can still create items. |
| 2.4 | Worked example ₹8,800 | ✅ | Unit test in `tests/week.test.ts`. |
| 2.5 | Ad management fee tiers | ⬜ | Out of v1 scope (PRD says "optional, later"). |
| 3 | Roles, 1–3 logins per client | ✅ | Max 3 active logins enforced. |
| 4 | Work Item, status flow, side states, approval rules, audit with IP, auto-sanction | ✅ | Revision requests beyond the free limit create a paid "Extra revision" item that needs Admin approval. |
| 5 | Admin dashboard: home, clients, work (table + kanban + filters + bulk), leads, billing, documents, settings | ✅ | |
| 6 | Client dashboard: home, my work, my leads, billing, documents | ✅ | |
| 7 | Document Manager: templates with variables, editor + preview, PDF, send, share link, statuses, e-acceptance, versions, required-docs checklist, block-work rule | ✅ | Editor is Markdown with live preview, not WYSIWYG (D-006), or upload your own PDF/Word file (D-021). Documents per client in Settings; unsent documents hidden from clients (D-022). Templates need a lawyer's review before real use. |
| 7A | Credentials: no signup, temp password (generated, or chosen by Admin — D-016), forced change, bcrypt, reset/deactivate, rate limit, idle timeout | ✅ | 0.4.1: admin two-step sign-in (TOTP + recovery codes) required; lockout per username+IP (D-023). Client two-step sign-in: ⬜. Staff roles / second admin: ⬜. Magic link / Telegram login: ⬜ (optional later). |
| 8 | Notifications: in-app + email; WhatsApp/Telegram copy-and-send | ✅ | Email needs `RESEND_API_KEY`; otherwise logged to the server console. Telegram bot: ⬜ (v2). |
| 9 | Data model | ✅ | See [DATABASE.md](DATABASE.md) for additions beyond the PRD. |
| 10 | Key screens | ✅ | |
| 11 | CSV export (work, leads, ledger), PDF invoice, metrics | ✅ | CSV only (opens in Excel); native .xlsx: ⬜. "Statement" PDF (multi-invoice): ⬜ — ledger CSV covers it. |
| 12 | Security: RBAC, isolation, hashed passwords, signed expiring file links, audit log, lead data deletion | ✅ | HTTPS by Vercel; DB backups depend on the Neon plan — see [RUNBOOK.md](RUNBOOK.md). Retention: leads auto-anonymised after N months (default 12, D-020) plus manual "Erase data". |
| 13 | Tech stack | ✅ | Next.js 16 + PostgreSQL (Drizzle). See [ARCHITECTURE.md](ARCHITECTURE.md). |
| 14 | Phase 2: lead webhook, payment ref, export, comments, reminders, DPA/deposit templates, auto-sanction | ✅ | Phase 3 (Telegram bot, Razorpay links, analytics): ⬜. |

## Verified on 25 Nov 2026

- `npm run typecheck`, `npm run lint`: clean.
- `npm test`: 28 unit tests pass (incl. storage drivers). With `TEST_DATABASE_URL` set: 13 integration tests also pass (41 total). Production build clean.
- v0.2.0: real file upload through the UI on the local driver; signed link returns the file, a tampered signature returns 403.
- Manual browser run (local, demo data): admin first login + forced password change; create client login + credentials message; create and submit Work Item; client login + forced change; client approval → Sanctioned; generate weekly invoice; invoice page; invoice PDF and document PDF return valid PDFs; ledger CSV totals match; NDA created from template with variables filled; phone width has no page-level horizontal scroll.
- Not verified by hand in the browser (covered by integration tests only): delivery → acceptance → revision UI, document acceptance UI, lead status UI clicks, CSV upload UI, cron endpoint call, email via Resend.

## Verified on 25 Nov 2026 (v0.2.1)

- Clean clone with **no environment variables**: `next build` succeeds (failed before with "DATABASE_URL is not set"); `drizzle-kit migrate` stops with the clear "No database URL found" message.
- `npm run typecheck`, `npm run lint` clean; 32 unit + 13 integration tests pass (45).
- Browser (local): admin sign-in → add client → create login with generated password → client sign-in → forced password change → client dashboard and "Request new work" form; create a second login with an Admin-chosen password. Test data removed afterwards.
- `/api/cron/daily`: 401 without the secret; `ok: true` with it.
- Vercel build logs for the failed deployment were **not read** (CLI token invalid on this Mac); the fix is based on reproducing the build locally. Confirm on the next deploy.

## Verified on 3 Dec 2026 (v0.4.1, security fixes, D-023) — not deployed

- Each of the 7 review findings confirmed in the code first. XSS reproduced before the fix: `[<img src=x onerror=alert(1)>](https://a.com)` rendered a live `<img onerror>`; after the fix it renders as text.
- `npm run typecheck`, `npm run lint` clean; `next build` clean (new routes `/login/verify`, `/setup-2fa`).
- Tests with `TEST_DATABASE_URL`: 121 total; the final full run passed 121/121. One earlier full run failed 1 test, the **pre-existing** "delivery requires a deliverable…" integration test, which then passed 4/4 alone: a timing flake (the re-delivery check compares a millisecond JS `deliveredAt` with Postgres's microsecond `created_at`). Not caused by 0.4.1; listed in Known gaps.
- New tests: `tests/security.test.ts` (53: 15 XSS payloads, template escaping, redirect cases, TLS config, RFC 6238 vectors, replay, encryption, recovery codes) and `tests/security-integration.test.ts` (16: lockout, full 2FA setup/sign-in/replay/recovery, upload checks + limit, webhook key/header/URL refusal/batch size/rate limits/pruning).
- `scripts/reset-admin-2fa.ts` run against the local test DB: two-step sign-in cleared.
- **Not verified in a browser**: the new screens (`/setup-2fa` QR + confirm, `/login/verify`, Settings recovery codes, client-page webhook key card). The server logic behind them is covered by the integration tests. Check by hand locally before or right after deploying.
- Production DB TLS: pg 8.23 already verified Neon's certificate in practice (URL `sslmode=require` overrides the old `rejectUnauthorized: false`), so the explicit `verify-full` changes no live behaviour today; it protects against the pg 9 change.

## Verified on 26 Nov 2026 (v0.4.0)

- Browser, local: Settings → Documents per client (untick DPA + Deposit) → Documents page shows n/a, progress 1/3 and "Still to send" (Contract, SOW) with Create links; Create → upload form preselects client and type; uploaded a PDF → shown inline on the admin page; sent; client portal checklist shows only sent/accepted documents (unsent SOW hidden); client sees the PDF inline (Viewed), accepts with typed name (locked, "Signed by Demo Staff"); client work list shows the Delivered column.
- Integration tests: uploaded doc lifecycle incl. new version on replacing a signed file and switching text ↔ file; per-client types drive checklist and work block; due-date change notifies the client and keeps approvals. Unit test for "overdue". 52 tests, typecheck, lint, clean build.

## Verified on 26 Nov 2026 (v0.3.0)

- **Production live** at https://www.vaultmedia.space (apex `vaultmedia.space` redirects to `www`). Build log: migrations applied. `/login` 200; `/admin`, `/portal` redirect to sign-in; `/api/cron/daily` 401 without the secret; `vercel schedules invoke daily-billing` → execution `succeeded`. Production admin `chief` seeded (temporary password, must be changed at first sign-in). Signing in on production was **not** done by Claude (safety rule: no password entry on production); Chief does the first sign-in.
- Browser, local (admin + client accounts): client approves → Sanctioned; Start work; Mark delivered refused without a deliverable; delivered with a link; client requests revision (free counter 1 used); re-delivery refused until a new deliverable is added; client accepts → "Running this week" shows the amount; client submits a payment reference; admin marks paid; admin imports a Meta-style CSV (invalid phone → not billable); client marks a lead Fake; admin sends an NDA; client opens it (Viewed) and accepts with typed name (locked); admin adds a setup-fee charge and a discount to an open invoice (totals recalculated); Settings shows the lead-retention field; phone width has no page-level horizontal scroll.
- Invoice PDF renders "₹" (checked visually from a rendered page image); typecheck, lint clean; 48 tests pass with `TEST_DATABASE_URL`; clean-clone production build passes and traces the font files into the PDF route.

## Known gaps and risks

1. **Blob driver tested with a mocked SDK only** (tests/storage.test.ts); first real upload on production should be checked by hand.
2. Database backups: Neon free plan keeps a short point-in-time restore window; consider a paid plan or a scheduled `pg_dump` before real billing data accumulates.
3. Legal templates are drafts, not legal advice.
4. No automated browser (E2E) tests yet.
5. Flaky test "delivery requires a deliverable…": the re-delivery rule compares `work_items.delivered_at` (set from JS, millisecond precision) with `attachments.created_at` (Postgres `now()`, microseconds), so a deliverable added in the same millisecond as a delivery can count as "new". Fix: set both times from the same clock (e.g. `delivered_at = now()` in SQL) or compare at millisecond precision. Found 3 Dec 2026, not fixed (outside the security change).
6. Security review item 8 (info) still open: void invoices are still downloadable by the client; no Content-Security-Policy header (D-023).
7. `npm audit` (3 Dec 2026): 9 warnings, all in existing packages (`@vercel/blob` → `@vercel/oidc`/`@vercel/cli-config`, `drizzle-kit` → `@esbuild-kit`, `cross-spawn`); none from `qrcode`. Not reviewed in detail.
