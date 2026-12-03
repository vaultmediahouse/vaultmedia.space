import { and, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { sameDigest, sha256 } from "@/lib/crypto";
import { addLeads, type LeadInput } from "@/server/leads";
import { consume, countEvents, recordEvent } from "@/server/rate-limit";

/**
 * Lead webhook (PRD §5 Leads, Phase 2): POST JSON from a form tool (Zapier, Make, Pabbly, a
 * custom Meta Lead Ads integration). Leads are billable, so this is locked down (D-023):
 *
 * - Auth: a per-client key, sent in the `X-Webhook-Key` header (or `Authorization: Bearer <key>`).
 *   Admin creates/rotates it on the client page; only its sha256 is stored. Keys in the URL
 *   (`?token=`) are refused: URLs end up in logs and browser history.
 * - Limits: 50 leads per call (a bigger batch is refused whole, nothing is dropped silently);
 *   30 calls a minute and 1,000 webhook leads a day per client; 20 failed key checks per IP
 *   in 10 minutes.
 * Body: one lead or an array: { name, phone, answers: { question: answer }, received_at? }.
 */
const MAX_LEADS_PER_CALL = 50;
const MAX_CALLS_PER_MINUTE = 30;
const MAX_LEADS_PER_DAY = 1000;
const MAX_FAILS_PER_IP = 20;

function presentedKey(req: Request): string {
  const header = req.headers.get("x-webhook-key")?.trim();
  if (header) return header;
  const auth = req.headers.get("authorization")?.trim() ?? "";
  return /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, "") : "";
}

function tooMany(retryAfter: number, message = "Too many requests") {
  return new Response(message, { status: 429, headers: { "Retry-After": String(retryAfter) } });
}

export async function POST(req: Request, ctx: RouteContext<"/api/leads/webhook/[clientId]">) {
  const { clientId } = await ctx.params;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  const failBucket = `webhook-fail:${ip}`;
  if ((await countEvents(failBucket, 600)) >= MAX_FAILS_PER_IP) return tooMany(600);

  if (new URL(req.url).searchParams.has("token")) {
    await recordEvent(failBucket);
    return new Response("Send the key in the X-Webhook-Key header. Keys in the URL are no longer accepted.", { status: 401 });
  }
  const key = presentedKey(req);
  const client = /^[0-9a-f-]{36}$/i.test(clientId) ? await db.query.clients.findFirst({ where: eq(schema.clients.id, clientId) }) : undefined;
  if (!key || !client?.leadWebhookKeyHash || !sameDigest(sha256(key), client.leadWebhookKeyHash)) {
    await recordEvent(failBucket);
    return new Response("Unauthorized", { status: 401 });
  }
  if (!client.active) return new Response("Unknown client", { status: 404 });

  const calls = await consume([{ bucket: `webhook:${clientId}`, max: MAX_CALLS_PER_MINUTE, windowSeconds: 60 }]);
  if (!calls.ok) return tooMany(calls.retryAfter);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("Body must be JSON", { status: 400 });
  }
  const list = (Array.isArray(body) ? body : [body]) as Record<string, unknown>[];
  if (list.length === 0) return Response.json({ ok: true, created: 0 });
  if (list.length > MAX_LEADS_PER_CALL) {
    return new Response(`Send at most ${MAX_LEADS_PER_CALL} leads per call.`, { status: 413 });
  }
  if (list.some((b) => !b || typeof b !== "object")) return new Response("Each lead must be a JSON object", { status: 400 });

  const since = new Date(Date.now() - 86_400_000);
  const [today] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.leads)
    .where(and(eq(schema.leads.clientId, clientId), eq(schema.leads.source, "webhook"), gt(schema.leads.createdAt, since)));
  if ((today?.n ?? 0) + list.length > MAX_LEADS_PER_DAY) {
    return tooMany(3600, `Daily limit of ${MAX_LEADS_PER_DAY} webhook leads reached for this client. Contact Vault Media House.`);
  }

  const inputs: LeadInput[] = list.map((b) => {
    const answers: Record<string, string> = {};
    if (b.answers && typeof b.answers === "object") {
      for (const [k, v] of Object.entries(b.answers as Record<string, unknown>).slice(0, 50)) {
        answers[k.slice(0, 200)] = String(v ?? "").slice(0, 2000);
      }
    }
    const t = b.received_at ? new Date(String(b.received_at)) : undefined;
    return {
      name: b.name ? String(b.name).slice(0, 200) : null,
      phone: b.phone ? String(b.phone).slice(0, 40) : null,
      answers,
      receivedAt: t && !Number.isNaN(t.getTime()) ? t : undefined,
      source: "webhook",
    };
  });
  const created = await addLeads(null, clientId, inputs);
  return Response.json({ ok: true, created: created.length });
}
