/**
 * Database-backed regression tests for the 29 Nov 2026 security review fixes (D-023, v0.4.1).
 * Run with TEST_DATABASE_URL (see tests/integration.test.ts); skipped otherwise.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

const enabled = !!process.env.TEST_DATABASE_URL;

describe("security fixes (integration)", async () => {
  if (!enabled) {
    it.skip("set TEST_DATABASE_URL to run the integration tests", () => {});
    return;
  }
  const { db, schema } = await import("@/db");
  const auth = await import("@/lib/auth");
  const twoFactor = await import("@/server/two-factor");
  const { totpCode, timeStep } = await import("@/lib/totp");
  const { sha256 } = await import("@/lib/crypto");
  const wi = await import("@/server/work-items");
  const docs = await import("@/server/documents");
  const rl = await import("@/server/rate-limit");
  const { POST: webhook } = await import("@/app/api/leads/webhook/[clientId]/route");
  type User = typeof schema.users.$inferSelect;

  let admin: User, clientA: User, clientB: User;
  let clientAId: string;
  const KEY = "vmhk_test-key-for-client-a";

  beforeAll(async () => {
    await db.execute(sql`truncate rate_limit_events, activity_log, notifications, invoice_lines, invoices, comments, attachments, leads, work_items, documents, doc_templates, rate_cards, sessions, login_attempts, users, clients, settings restart identity cascade`);
    const [a] = await db.insert(schema.clients).values({ company: "Client A", leadWebhookKeyHash: sha256(KEY), leadWebhookKeyCreatedAt: new Date() }).returning();
    const [b] = await db.insert(schema.clients).values({ company: "Client B" }).returning();
    clientAId = a.id;
    await db.insert(schema.rateCards).values([{ clientId: a.id }, { clientId: b.id }]);
    [admin] = await db.insert(schema.users).values({ role: "admin", name: "Chief", username: "chief", passwordHash: "x", mustChangePassword: false }).returning();
    [clientA] = await db.insert(schema.users).values({ role: "client", name: "A", username: "a", passwordHash: "x", clientId: a.id, mustChangePassword: false }).returning();
    [clientB] = await db.insert(schema.users).values({ role: "client", name: "B", username: "b", passwordHash: "x", clientId: b.id, mustChangePassword: false }).returning();
  });

  describe("finding 7: login lockout is per username + IP", () => {
    beforeEach(async () => {
      await db.execute(sql`truncate login_attempts`);
    });
    it("failures from an attacker's IP do not lock the real user out", async () => {
      for (let i = 0; i < 10; i++) await auth.recordAttempt("a", "6.6.6.6", false);
      expect(await auth.isRateLimited("a", "6.6.6.6")).toBe(true);
      expect(await auth.isRateLimited("a", "1.2.3.4")).toBe(false);
    });
    it("locks the pair after 5 failures", async () => {
      for (let i = 0; i < 4; i++) await auth.recordAttempt("a", "1.1.1.1", false);
      expect(await auth.isRateLimited("a", "1.1.1.1")).toBe(false);
      await auth.recordAttempt("a", "1.1.1.1", false);
      expect(await auth.isRateLimited("a", "1.1.1.1")).toBe(true);
    });
    it("one IP spraying many usernames is stopped after 20 failures", async () => {
      for (let i = 0; i < 20; i++) await auth.recordAttempt(`user${i}`, "7.7.7.7", false);
      expect(await auth.isRateLimited("someone-new", "7.7.7.7")).toBe(true);
    });
  });

  describe("finding 3: admin two-step sign-in", () => {
    it("admins without it are gated; clients are not", () => {
      expect(auth.needsTwoFactorSetup(admin)).toBe(true);
      expect(auth.needsTwoFactorSetup(clientA)).toBe(false);
      expect(auth.homeFor(admin)).toBe("/setup-2fa");
      expect(auth.homeFor({ ...admin, mustChangePassword: true })).toBe("/change-password");
    });
    it("setup, sign-in code, replay block and one-time recovery codes", async () => {
      const secret = await twoFactor.startSetup(admin);
      const fresh = await db.query.users.findFirst({ where: eq(schema.users.id, admin.id) });
      expect(fresh!.totpSecret).not.toContain(secret); // stored encrypted
      expect(twoFactor.pendingSecret(fresh!)).toBe(secret);
      await expect(twoFactor.confirmSetup(admin, "000000")).rejects.toThrow(/not right/);
      const step = timeStep();
      const codes = await twoFactor.confirmSetup(admin, totpCode(secret, step));
      expect(codes).toHaveLength(8);
      const enabled = (await db.query.users.findFirst({ where: eq(schema.users.id, admin.id) }))!;
      expect(enabled.totpEnabledAt).not.toBeNull();
      expect(auth.homeFor(enabled)).toBe("/admin");
      await expect(twoFactor.startSetup(enabled)).rejects.toThrow(/already on/);

      // The code used for setup cannot be used again to sign in.
      expect(await twoFactor.checkSecondFactor(enabled, totpCode(secret, step))).toBeNull();
      // The next step's code works once.
      expect(await twoFactor.checkSecondFactor(enabled, totpCode(secret, step + 1))).toBe("totp");
      expect(await twoFactor.checkSecondFactor(enabled, totpCode(secret, step + 1))).toBeNull();
      expect(await twoFactor.checkSecondFactor(enabled, "123456")).toBeNull();

      // Recovery code: works once, typed with any case/spacing.
      expect(await twoFactor.checkSecondFactor(enabled, codes[0].toUpperCase())).toBe("recovery");
      expect(await twoFactor.checkSecondFactor(enabled, codes[0])).toBeNull();
      const after = (await db.query.users.findFirst({ where: eq(schema.users.id, admin.id) }))!;
      expect(after.totpRecoveryHashes).toHaveLength(7);
      expect(after.totpRecoveryHashes).not.toContain(codes[1]); // hashes only
    });
    it("a user without two-step sign-in cannot pass the second step", async () => {
      expect(await twoFactor.checkSecondFactor(clientA, "123456")).toBeNull();
    });
  });

  describe("finding 6: upload permission is checked before storing", () => {
    it("another client's item is refused before any file is stored", async () => {
      const item = await wi.createWorkItem(clientA, { clientId: clientAId, type: "image", title: "Post", qty: 1, submit: true });
      await expect(wi.assertCanAttach(clientB, item.id, "brief")).rejects.toThrow(/not found/i);
      await expect(wi.assertCanAttach(clientA, item.id, "deliverable")).rejects.toThrow(/Only Admin/);
      await expect(wi.assertCanAttach(clientA, item.id, "brief")).resolves.toBeTruthy();
    });
    it("acceptance checks run before the signed PDF is stored", async () => {
      await expect(docs.assertCanAccept(clientB, "00000000-0000-0000-0000-000000000000", { typedName: "Bee", agreed: true })).rejects.toThrow(/not found/i);
    });
    it("uploads are rate limited per user", async () => {
      for (let i = 0; i < 30; i++) await rl.consumeUpload(clientB.id);
      await expect(rl.consumeUpload(clientB.id)).rejects.toThrow(/Too many uploads/);
      await rl.consumeUpload(clientA.id); // other users unaffected
    });
  });

  describe("finding 2: lead webhook", () => {
    const call = (opts: { key?: string; query?: string; body?: unknown; ip?: string; header?: "x" | "bearer" }) => {
      const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opts.ip ?? "9.9.9.9" };
      if (opts.key) {
        if (opts.header === "bearer") headers.authorization = `Bearer ${opts.key}`;
        else headers["x-webhook-key"] = opts.key;
      }
      const req = new Request(`http://localhost/api/leads/webhook/${clientAId}${opts.query ?? ""}`, {
        method: "POST",
        headers,
        body: JSON.stringify(opts.body ?? { name: "Ravi", phone: "9876543210", answers: { business: "Gym" } }),
      });
      return webhook(req, { params: Promise.resolve({ clientId: clientAId }) } as never);
    };
    beforeEach(async () => {
      await db.execute(sql`truncate rate_limit_events`);
    });

    it("accepts the per-client key in the header (both forms)", async () => {
      const r = await call({ key: KEY });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, created: 1 });
      expect((await call({ key: KEY, header: "bearer", body: { name: "S", phone: "9123456780" } })).status).toBe(200);
    });
    it("refuses keys in the URL, wrong keys and the old APP_SECRET-signed token", async () => {
      expect((await call({ query: `?token=${KEY}` })).status).toBe(401);
      expect((await call({ key: "vmhk_wrong" })).status).toBe(401);
      const { sign } = await import("@/lib/crypto");
      expect((await call({ key: sign(`lead-webhook:${clientAId}`) })).status).toBe(401);
      expect((await call({})).status).toBe(401);
    });
    it("a client with no key has the webhook off", async () => {
      const [c] = await db.insert(schema.clients).values({ company: "No key" }).returning();
      const req = new Request(`http://localhost/api/leads/webhook/${c.id}`, { method: "POST", headers: { "x-webhook-key": KEY }, body: "{}" });
      expect((await webhook(req, { params: Promise.resolve({ clientId: c.id }) } as never)).status).toBe(401);
    });
    it("refuses oversized batches whole instead of dropping leads", async () => {
      const before = await db.$count(schema.leads, eq(schema.leads.clientId, clientAId));
      const many = Array.from({ length: 51 }, (_, i) => ({ name: `L${i}`, phone: `90000000${String(i).padStart(2, "0")}` }));
      expect((await call({ key: KEY, body: many })).status).toBe(413);
      expect(await db.$count(schema.leads, eq(schema.leads.clientId, clientAId))).toBe(before);
    });
    it("rate limits calls per client", async () => {
      for (let i = 0; i < 30; i++) await rl.recordEvent(`webhook:${clientAId}`);
      const r = await call({ key: KEY });
      expect(r.status).toBe(429);
      expect(r.headers.get("retry-after")).toBe("60");
    });
    it("blocks an IP after 20 failed key checks, even with the right key", async () => {
      for (let i = 0; i < 20; i++) expect((await call({ key: `vmhk_guess${i}`, ip: "5.5.5.5" })).status).toBe(401);
      expect((await call({ key: KEY, ip: "5.5.5.5" })).status).toBe(429);
      expect((await call({ key: KEY, ip: "4.4.4.4" })).status).toBe(200);
    });
    it("old rate-limit rows are pruned by the daily job", async () => {
      await db.insert(schema.rateLimitEvents).values({ bucket: "old", createdAt: new Date(Date.now() - 3 * 86_400_000) });
      expect(await rl.pruneRateLimitEvents()).toBeGreaterThanOrEqual(1);
      expect(await rl.countEvents("old", 10 * 86_400)).toBe(0);
    });
  });
});
