/**
 * Resolves the Postgres connection string.
 *
 * Vercel Marketplace integrations do not all use the name DATABASE_URL: Neon sets DATABASE_URL and
 * DATABASE_URL_UNPOOLED (or POSTGRES_URL…), Supabase sets POSTGRES_URL and POSTGRES_URL_NON_POOLING.
 * The app accepts any of them so a deploy does not fail on a naming difference (D-015).
 * Migrations prefer the direct (non-pooled) connection; the app prefers the pooled one.
 */
type Env = Record<string, string | undefined>;

const APP_KEYS = ["DATABASE_URL", "POSTGRES_URL", "POSTGRES_PRISMA_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL_NON_POOLING"];
const MIGRATE_KEYS = ["DATABASE_URL_UNPOOLED", "POSTGRES_URL_NON_POOLING", "DATABASE_URL", "POSTGRES_URL"];

function first(env: Env, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = env[k]?.trim();
    if (v) return v;
  }
  return undefined;
}

export function resolveDatabaseUrl(env: Env = process.env): string | undefined {
  return first(env, APP_KEYS);
}

export function resolveMigrationUrl(env: Env = process.env): string | undefined {
  return first(env, MIGRATE_KEYS);
}

/**
 * TLS for the database connection (D-023). Any URL that asks for TLS (`sslmode=require`,
 * `prefer`, `verify-ca`, `no-verify`, `ssl=true`…) is upgraded to `sslmode=verify-full`, and the
 * pool gets `rejectUnauthorized: true`: the server's certificate must chain to a trusted CA and
 * match the host name. Neon uses a publicly trusted certificate, so Node's built-in CA list is
 * enough. Before 0.4.1 the pool passed `rejectUnauthorized: false`; pg 8.x happened to override
 * that with its own `require` = verify-full rule, but pg 9 switches `require` to "encrypt
 * without checking", so the intent is now explicit. URLs without TLS (local dev) are unchanged.
 */
const TLS_MODES = new Set(["require", "prefer", "allow", "verify-ca", "verify-full", "no-verify"]);

export function poolConnection(url: string): { connectionString: string; ssl?: { rejectUnauthorized: true } } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { connectionString: url };
  }
  const mode = u.searchParams.get("sslmode")?.toLowerCase();
  const sslFlag = u.searchParams.get("ssl")?.toLowerCase();
  const wantsTls = (mode !== undefined && TLS_MODES.has(mode)) || sslFlag === "true" || sslFlag === "1" || sslFlag === "no-verify";
  if (!wantsTls) return { connectionString: url };
  u.searchParams.set("sslmode", "verify-full");
  u.searchParams.delete("ssl");
  u.searchParams.delete("uselibpqcompat");
  return { connectionString: u.toString(), ssl: { rejectUnauthorized: true } };
}

export const MISSING_DB_MESSAGE =
  "No database URL found. Set DATABASE_URL (or connect Neon/Supabase in Vercel → Storage, which sets " +
  "DATABASE_URL / POSTGRES_URL) for this environment. Locally: copy .env.example to .env.local.";
