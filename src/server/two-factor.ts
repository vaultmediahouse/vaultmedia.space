import "server-only";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { User } from "@/db/schema";
import { normaliseRecoveryCode, open, recoveryCodes, seal, sha256 } from "@/lib/crypto";
import { newTotpSecret, verifyTotp } from "@/lib/totp";
import { audit } from "@/lib/audit";

/**
 * Two-step sign-in (TOTP) for admins (finding 3, D-023). The secret is stored encrypted; a
 * confirmed setup also creates 8 one-time recovery codes (stored as sha256).
 */
const PURPOSE = "totp";

async function reload(userId: string): Promise<User> {
  const u = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!u) throw new Error("User not found.");
  return u;
}

/** Start (or restart) setup: a fresh secret, not active until confirmed with a code. */
export async function startSetup(user: User): Promise<string> {
  const fresh = await reload(user.id);
  if (fresh.totpEnabledAt) throw new Error("Two-step sign-in is already on.");
  const secret = newTotpSecret();
  await db.update(schema.users).set({ totpSecret: seal(secret, PURPOSE), totpLastStep: null }).where(eq(schema.users.id, user.id));
  return secret;
}

/** The secret of a setup in progress (for the QR code), or null. */
export function pendingSecret(user: User): string | null {
  if (user.totpEnabledAt || !user.totpSecret) return null;
  return open(user.totpSecret, PURPOSE);
}

/** Confirm setup with the first code from the app. Returns the recovery codes (show once). */
export async function confirmSetup(user: User, code: string): Promise<string[]> {
  const fresh = await reload(user.id);
  if (fresh.totpEnabledAt) throw new Error("Two-step sign-in is already on.");
  const secret = fresh.totpSecret ? open(fresh.totpSecret, PURPOSE) : null;
  if (!secret) throw new Error("Start the setup again.");
  const step = verifyTotp(secret, code);
  if (step === null) throw new Error("That code is not right. Check the phone's time is automatic and try the newest code.");
  const codes = recoveryCodes();
  await db
    .update(schema.users)
    .set({ totpEnabledAt: new Date(), totpLastStep: step, totpRecoveryHashes: codes.map((c) => sha256(normaliseRecoveryCode(c))) })
    .where(and(eq(schema.users.id, user.id), isNull(schema.users.totpEnabledAt)));
  await audit({ userId: user.id, entity: "user", entityId: user.id, action: "totp_enabled" });
  return codes;
}

/**
 * Check the second step at sign-in: a 6-digit app code, or a recovery code (used up on success).
 * The database update is conditional, so the same code cannot be accepted twice even by two
 * requests at once.
 */
export async function checkSecondFactor(user: User, input: string): Promise<"totp" | "recovery" | null> {
  const fresh = await reload(user.id);
  if (!fresh.totpEnabledAt || !fresh.totpSecret) return null;
  const typed = input.trim();
  if (/^\d{3}\s?\d{3}$/.test(typed)) {
    const secret = open(fresh.totpSecret, PURPOSE);
    if (!secret) return null;
    const step = verifyTotp(secret, typed, { lastStep: fresh.totpLastStep });
    if (step === null) return null;
    const rows = await db
      .update(schema.users)
      .set({ totpLastStep: step })
      .where(and(eq(schema.users.id, user.id), or(isNull(schema.users.totpLastStep), lt(schema.users.totpLastStep, step))))
      .returning({ id: schema.users.id });
    return rows.length ? "totp" : null;
  }
  const hash = sha256(normaliseRecoveryCode(typed));
  if (!fresh.totpRecoveryHashes.includes(hash)) return null;
  const rows = await db
    .update(schema.users)
    .set({ totpRecoveryHashes: sql`array_remove(${schema.users.totpRecoveryHashes}, ${hash})` })
    .where(and(eq(schema.users.id, user.id), sql`${hash} = any(${schema.users.totpRecoveryHashes})`))
    .returning({ id: schema.users.id });
  if (!rows.length) return null;
  await audit({ userId: user.id, entity: "user", entityId: user.id, action: "totp_recovery_code_used", after: { left: fresh.totpRecoveryHashes.length - 1 } });
  return "recovery";
}

/** New set of recovery codes (old ones stop working). Needs a current app code. */
export async function regenerateRecoveryCodes(user: User, code: string): Promise<string[]> {
  const ok = await checkSecondFactor(user, code);
  if (ok !== "totp") throw new Error("Enter the current 6-digit code from your app.");
  const codes = recoveryCodes();
  await db.update(schema.users).set({ totpRecoveryHashes: codes.map((c) => sha256(normaliseRecoveryCode(c))) }).where(eq(schema.users.id, user.id));
  await audit({ userId: user.id, entity: "user", entityId: user.id, action: "totp_recovery_codes_regenerated" });
  return codes;
}
