/**
 * Emergency: an admin lost the authenticator phone AND all recovery codes (D-023).
 *
 *   npx tsx --env-file=<env file> scripts/reset-admin-2fa.ts <username>
 *
 * Turns two-step sign-in off for that admin and signs out all their sessions. At the next
 * sign-in (password only) they are sent straight to /setup-2fa and must set it up again before
 * any admin page opens. Writes one audit entry. Run it from the owner's Mac only; see RUNBOOK.
 * This WRITES to whatever database the env file points at: for production, the owner's OK first.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db";

async function main() {
  const username = (process.argv[2] ?? "").trim().toLowerCase();
  if (!username) throw new Error("Usage: npx tsx --env-file=<env file> scripts/reset-admin-2fa.ts <username>");
  const user = await db.query.users.findFirst({ where: eq(schema.users.username, username) });
  if (!user) throw new Error(`No user "${username}".`);
  if (user.role !== "admin") throw new Error(`"${username}" is not an admin.`);
  await db
    .update(schema.users)
    .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpRecoveryHashes: [] })
    .where(eq(schema.users.id, user.id));
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, user.id));
  await db.insert(schema.activityLog).values({ userId: null, entity: "user", entityId: user.id, action: "totp_reset_by_script" });
  console.log(`Two-step sign-in reset for ${username}. They must set it up again at next sign-in.`);
  await db.$client.end();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
