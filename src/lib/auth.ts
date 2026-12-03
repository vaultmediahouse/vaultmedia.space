import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { and, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import type { User } from "@/db/schema";
import { randomToken, sha256, sign, verify } from "./crypto";
import { getSettings } from "./settings";

/**
 * Username + password auth with server-side sessions (PRD §7A).
 * - No public signup; Admin creates every user.
 * - Passwords hashed with bcrypt (cost 12).
 * - Cookie holds a random token; only its sha256 is stored, so a DB leak cannot hijack sessions.
 * - Sessions expire after inactivity (settings.sessionIdleMinutes) and after 7 days absolute.
 * - Login rate limit (D-023): 5 failed attempts for the same username FROM THE SAME IP, or 20
 *   failed attempts from one IP across all usernames, in 15 minutes. Before 0.4.1 any 5 failures
 *   for a username from anywhere locked it, so a stranger could lock a client out at will.
 *   On Vercel the IP comes from x-forwarded-for, which Vercel sets itself (clients cannot spoof it).
 * - Admins must use two-step sign-in (TOTP). An admin session without it can only reach
 *   /setup-2fa (and /change-password); getCurrentUser() treats it as signed out.
 */

export const SESSION_COOKIE = "vmh_session";
const ABSOLUTE_SESSION_DAYS = 7;
export const MAX_FAILED_PER_PAIR = 5;
export const MAX_FAILED_PER_IP = 20;
const FAIL_WINDOW_MIN = 15;

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 12);
}

export async function verifyPassword(pw: string, hash: string) {
  return bcrypt.compare(pw, hash);
}

export function passwordProblems(pw: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters.";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "Use letters and at least one number.";
  return null;
}

export async function isRateLimited(username: string, ip: string): Promise<boolean> {
  const since = new Date(Date.now() - FAIL_WINDOW_MIN * 60_000);
  const [row] = await db
    .select({
      pair: sql<number>`count(*) filter (where ${schema.loginAttempts.username} = ${username})::int`,
      ip: sql<number>`count(*)::int`,
    })
    .from(schema.loginAttempts)
    .where(
      and(
        eq(schema.loginAttempts.success, false),
        gt(schema.loginAttempts.createdAt, since),
        eq(schema.loginAttempts.ip, ip),
      ),
    );
  return (row?.pair ?? 0) >= MAX_FAILED_PER_PAIR || (row?.ip ?? 0) >= MAX_FAILED_PER_IP;
}

export async function recordAttempt(username: string, ip: string, success: boolean) {
  await db.insert(schema.loginAttempts).values({ username, ip, success });
}

export async function createSession(userId: string, ip: string, ua: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + ABSOLUTE_SESSION_DAYS * 86_400_000);
  await db.insert(schema.sessions).values({
    tokenHash: sha256(token),
    userId,
    ip,
    userAgent: ua.slice(0, 300),
    expiresAt,
  });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, sha256(token)));
  }
  jar.delete(SESSION_COOKIE);
}

export async function destroyAllSessionsFor(userId: string) {
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
}

/** True for an admin who has not finished two-step sign-in setup (they may only set it up). */
export function needsTwoFactorSetup(user: Pick<User, "role" | "totpEnabledAt">): boolean {
  return user.role === "admin" && !user.totpEnabledAt;
}

/**
 * The user this session belongs to, or null, WITHOUT the two-step and temp-password gates.
 * Only for the pages that let such a user finish those steps (/, /login, /change-password,
 * /setup-2fa). Everything else uses getCurrentUser / requireUser.
 */
export const getSessionUser = cache(async (): Promise<User | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const tokenHash = sha256(token);
  const row = await db
    .select({ session: schema.sessions, user: schema.users })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(eq(schema.sessions.tokenHash, tokenHash))
    .limit(1);
  const hit = row[0];
  if (!hit) return null;
  const now = new Date();
  const { sessionIdleMinutes } = await getSettings();
  const idleLimit = hit.session.lastSeenAt.getTime() + sessionIdleMinutes * 60_000;
  if (hit.session.expiresAt < now || idleLimit < now.getTime() || !hit.user.active) {
    await db.delete(schema.sessions).where(eq(schema.sessions.id, hit.session.id));
    return null;
  }
  // Throttle writes: only bump lastSeenAt once a minute.
  if (now.getTime() - hit.session.lastSeenAt.getTime() > 60_000) {
    await db
      .update(schema.sessions)
      .set({ lastSeenAt: now })
      .where(eq(schema.sessions.id, hit.session.id));
  }
  if (hit.user.role === "client" && hit.user.clientId) {
    const client = await db.query.clients.findFirst({
      where: eq(schema.clients.id, hit.user.clientId),
    });
    if (!client?.active) return null;
  }
  return hit.user;
});

/**
 * Current fully signed-in user, or null. Cached per request. Null also for a session that still
 * has a temporary password or (admins) no two-step sign-in, so API routes can't be used before
 * those steps are done (D-023).
 */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const user = await getSessionUser();
  if (!user || user.mustChangePassword || needsTwoFactorSetup(user)) return null;
  return user;
});

/** Where a signed-in user should go first. */
export function homeFor(user: User): string {
  if (user.mustChangePassword) return "/change-password";
  if (needsTwoFactorSetup(user)) return "/setup-2fa";
  return user.role === "admin" ? "/admin" : "/portal";
}

/**
 * For pages and actions: redirect to login if signed out, to password change if a temp password
 * is in use, and (admins) to two-step setup if it is not on yet.
 */
export async function requireUser(opts: { allowTempPassword?: boolean; allowNo2fa?: boolean } = {}): Promise<User> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword && !opts.allowTempPassword) redirect("/change-password");
  if (needsTwoFactorSetup(user) && !opts.allowNo2fa) redirect("/setup-2fa");
  return user;
}

// ---------------------------------------------------------------------------
// Two-step sign-in: the short gap between "password correct" and "code correct"
// ---------------------------------------------------------------------------

export const MFA_COOKIE = "vmh_mfa";
const MFA_MINUTES = 5;

type MfaPending = { u: string; exp: number; next: string; pw: string };

/** After a correct password for a TOTP user: remember who they are for 5 minutes (signed cookie). */
export async function startMfa(user: User, next: string) {
  const body: MfaPending = { u: user.id, exp: Date.now() + MFA_MINUTES * 60_000, next, pw: sha256(user.passwordHash).slice(0, 16) };
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  const jar = await cookies();
  jar.set(MFA_COOKIE, `${payload}.${sign(`mfa:${payload}`)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MFA_MINUTES * 60,
  });
}

/** The pending user (still active, same password) or null if missing, tampered or expired. */
export async function readMfa(): Promise<{ user: User; next: string } | null> {
  const raw = (await cookies()).get(MFA_COOKIE)?.value;
  if (!raw) return null;
  const [payload, sig] = raw.split(".");
  if (!payload || !sig || !verify(`mfa:${payload}`, sig)) return null;
  let body: MfaPending;
  try {
    body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof body.exp !== "number" || body.exp < Date.now()) return null;
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, body.u) });
  if (!user || !user.active || !user.totpEnabledAt || sha256(user.passwordHash).slice(0, 16) !== body.pw) return null;
  return { user, next: typeof body.next === "string" ? body.next : "" };
}

export async function clearMfa() {
  (await cookies()).delete(MFA_COOKIE);
}

export async function requireAdmin(): Promise<User> {
  const user = await requireUser();
  if (user.role !== "admin") redirect("/portal");
  return user;
}

export type ClientUser = User & { clientId: string };

export async function requireClient(): Promise<ClientUser> {
  const user = await requireUser();
  if (user.role !== "client" || !user.clientId) redirect("/admin");
  return user as ClientUser;
}

/**
 * Data isolation guard (PRD §3, §15): returns the client_id the user may access.
 * Admin may access any client; a client user only their own.
 */
export function assertClientAccess(user: User, clientId: string) {
  if (user.role === "admin") return;
  if (user.clientId !== clientId) throw new Error("Not allowed.");
}
