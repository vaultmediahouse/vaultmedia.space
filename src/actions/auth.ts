"use server";

import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import {
  clearMfa,
  createSession,
  destroySession,
  getSessionUser,
  hashPassword,
  homeFor,
  isRateLimited,
  passwordProblems,
  readMfa,
  recordAttempt,
  requireUser,
  startMfa,
  verifyPassword,
  destroyAllSessionsFor,
} from "@/lib/auth";
import type { User } from "@/db/schema";
import { clientIp, userAgent } from "@/lib/request";
import { audit } from "@/lib/audit";
import { safeNextPath } from "@/lib/safe-redirect";
import { fail, ok, str, type ActionState } from "@/lib/action";
import * as twoFactor from "@/server/two-factor";

// Constant-time-ish dummy hash so unknown usernames take as long as wrong passwords.
const DUMMY_HASH = "$2b$12$fiAYbDmJp02FB.5NyQeksOX/D3ZxdiIOrRNxC.jfQS7psouMppINa";
const LOCKED = "Too many failed attempts. Wait 15 minutes and try again, or ask Vault Media House to reset your password.";

/** Session start + redirect, shared by password-only and password+code sign-ins. */
async function finishSignIn(user: User, ip: string, next: string): Promise<never> {
  await recordAttempt(user.username, ip, true);
  await createSession(user.id, ip, await userAgent());
  await db.update(schema.users).set({ lastLogin: new Date() }).where(eq(schema.users.id, user.id));
  await audit({ userId: user.id, clientId: user.clientId, entity: "user", entityId: user.id, action: "login" });
  const home = homeFor(user);
  // Only a same-site path is accepted as "next" (D-023); the temp-password and 2FA-setup steps come first.
  redirect(home === "/admin" || home === "/portal" ? (safeNextPath(next) ?? home) : home);
}

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const username = str(fd, "username").trim().toLowerCase();
  const password = str(fd, "password");
  if (!username || !password) return fail("Enter your username and password.");
  const ip = await clientIp();
  if (await isRateLimited(username, ip)) return fail(LOCKED);
  const user = await db.query.users.findFirst({ where: eq(schema.users.username, username) });
  const valid = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid || !user.active) {
    await recordAttempt(username, ip, false);
    return fail("Wrong username or password.");
  }
  if (user.clientId) {
    const client = await db.query.clients.findFirst({ where: eq(schema.clients.id, user.clientId) });
    if (!client?.active) {
      await recordAttempt(username, ip, false);
      return fail("This account is not active. Contact Vault Media House.");
    }
  }
  const next = str(fd, "next");
  if (user.totpEnabledAt) {
    // Password is right; the session starts only after the code (D-023).
    await startMfa(user, next);
    redirect("/login/verify");
  }
  return finishSignIn(user, ip, next);
}

/** Second step: 6-digit code from the authenticator app, or a one-time recovery code. */
export async function verifyMfaAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const pending = await readMfa();
  if (!pending) redirect("/login");
  const { user, next } = pending;
  const ip = await clientIp();
  if (await isRateLimited(user.username, ip)) return fail(LOCKED);
  const result = await twoFactor.checkSecondFactor(user, str(fd, "code"));
  if (!result) {
    await recordAttempt(user.username, ip, false);
    return fail("That code is not right. Use the newest code from your app, or a recovery code.");
  }
  await clearMfa();
  return finishSignIn(user, ip, next);
}

export async function changePasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  const current = str(fd, "current");
  const next = str(fd, "password");
  const confirm = str(fd, "confirm");
  if (!(await verifyPassword(current, user.passwordHash))) return fail("Your current password is wrong.");
  const problem = passwordProblems(next);
  if (problem) return fail(problem);
  if (next !== confirm) return fail("The two new passwords do not match.");
  if (next === current) return fail("Choose a password different from the temporary one.");
  await db
    .update(schema.users)
    .set({ passwordHash: await hashPassword(next), mustChangePassword: false })
    .where(eq(schema.users.id, user.id));
  // Sign out every other session, then start a fresh one here.
  await destroyAllSessionsFor(user.id);
  await createSession(user.id, await clientIp(), await userAgent());
  await audit({ userId: user.id, clientId: user.clientId, entity: "user", entityId: user.id, action: "password_changed" });
  if (user.mustChangePassword) redirect(homeFor({ ...user, mustChangePassword: false }));
  return ok("Password changed.");
}

/** Two-step setup, step 1: make a new secret (shown as a QR code on /setup-2fa). */
export async function startTotpSetupAction(): Promise<void> {
  const user = await requireUser({ allowNo2fa: true });
  if (user.role !== "admin") redirect("/portal");
  await twoFactor.startSetup(user);
  redirect("/setup-2fa");
}

/** Two-step setup, step 2: confirm with the first code. Shows the recovery codes once. */
export async function confirmTotpSetupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser({ allowNo2fa: true });
  if (user.role !== "admin") return fail("Admin only.");
  let codes: string[];
  try {
    codes = await twoFactor.confirmSetup(user, str(fd, "code"));
  } catch (e) {
    return fail((e as Error).message);
  }
  // Any session that signed in with the password alone ends now; this one starts fresh.
  await destroyAllSessionsFor(user.id);
  await createSession(user.id, await clientIp(), await userAgent());
  return ok("Two-step sign-in is on. Save these recovery codes somewhere safe (not on the same phone). Each works once if you lose the phone. They are shown only now.", {
    copy: `Vault Media House portal: recovery codes for ${user.username}\n\n${codes.join("\n")}`,
  });
}

/** Settings: replace the recovery codes (needs a current app code). */
export async function regenerateRecoveryCodesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser();
  if (user.role !== "admin") return fail("Admin only.");
  try {
    const codes = await twoFactor.regenerateRecoveryCodes(user, str(fd, "code"));
    return ok("New recovery codes made; the old ones no longer work. Save these now.", {
      copy: `Vault Media House portal: recovery codes for ${user.username}\n\n${codes.join("\n")}`,
    });
  } catch (e) {
    return fail((e as Error).message);
  }
}

export async function logoutAction() {
  await destroySession();
  await clearMfa();
  redirect("/login");
}
