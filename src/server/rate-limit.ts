import "server-only";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db, schema } from "@/db";

/**
 * Database-backed rate limiter (D-023). The portal runs on Vercel functions with no shared
 * memory, so counts live in `rate_limit_events`. Good enough for this scale (a handful of
 * clients); two requests racing at the exact limit may both pass, which is acceptable.
 */
export type Limit = { bucket: string; max: number; windowSeconds: number };

/** How many events this bucket has in the window. */
export async function countEvents(bucket: string, windowSeconds: number): Promise<number> {
  const since = new Date(Date.now() - windowSeconds * 1000);
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.rateLimitEvents)
    .where(and(eq(schema.rateLimitEvents.bucket, bucket), gt(schema.rateLimitEvents.createdAt, since)));
  return row?.n ?? 0;
}

/** Record one event without checking (e.g. a failed attempt that should count later). */
export async function recordEvent(bucket: string): Promise<void> {
  await db.insert(schema.rateLimitEvents).values({ bucket });
}

/**
 * Count one event against every limit. Returns ok=false (and records nothing) if any limit is
 * already used up; `retryAfter` is the window length in seconds of the limit that was hit.
 */
export async function consume(limits: Limit[]): Promise<{ ok: true } | { ok: false; retryAfter: number }> {
  for (const l of limits) {
    if ((await countEvents(l.bucket, l.windowSeconds)) >= l.max) return { ok: false, retryAfter: l.windowSeconds };
  }
  await db.insert(schema.rateLimitEvents).values(limits.map((l) => ({ bucket: l.bucket })));
  return { ok: true };
}

/** Daily job: delete events older than two days. Returns rows deleted. */
export async function pruneRateLimitEvents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - 2 * 86_400_000);
  const rows = await db.delete(schema.rateLimitEvents).where(lt(schema.rateLimitEvents.createdAt, cutoff)).returning({ id: schema.rateLimitEvents.id });
  return rows.length;
}

/** Upload limit per signed-in user: 30 files per 10 minutes (finding 6, D-023). */
export async function consumeUpload(userId: string): Promise<void> {
  const r = await consume([{ bucket: `upload:${userId}`, max: 30, windowSeconds: 600 }]);
  if (!r.ok) throw new Error("Too many uploads in a short time. Wait a few minutes and try again.");
}
