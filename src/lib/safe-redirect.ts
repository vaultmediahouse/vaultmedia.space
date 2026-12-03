/**
 * Where to send someone after sign-in (D-023). The `next` value comes from the URL, so anyone
 * can craft it. Only a path on this site is allowed:
 * - must start with a single "/" (not "//host", which browsers treat as another site);
 * - no backslashes anywhere (browsers turn "/\evil.example" into "//evil.example");
 * - no control characters or whitespace tricks;
 * - after resolving against a dummy origin, the origin must be unchanged.
 * Anything else returns null and the caller uses the role's home page.
 */
const BASE = "http://portal.invalid";

export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || next.length > 512) return null;
  if (!next.startsWith("/") || next.startsWith("//")) return null;
  if (next.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f\s]/.test(next)) return null;
  let url: URL;
  try {
    url = new URL(next, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  return url.pathname + url.search + url.hash;
}
