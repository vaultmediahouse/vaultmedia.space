import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function secret(): string {
  const s = process.env.APP_SECRET;
  if (!s || s === "change-me") throw new Error("APP_SECRET must be set to a long random value.");
  return s;
}

export function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function verify(payload: string, signature: string): boolean {
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Constant-time comparison of two hex digests (e.g. sha256 of a presented key vs the stored hash). */
export function sameDigest(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Encrypt a small secret for storage (AES-256-GCM, key derived from APP_SECRET with HKDF and a
 * per-purpose label). Used for TOTP secrets so a database leak alone does not reveal them (D-023).
 * Format: "v1.<iv>.<tag>.<ciphertext>" (base64url). Changing APP_SECRET makes old values unreadable.
 */
function boxKey(purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret(), "vmh-secret-box", `v1:${purpose}`, 32));
}

export function seal(plaintext: string, purpose: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", boxKey(purpose), iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function open(sealed: string, purpose: string): string | null {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || ct === undefined) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", boxKey(purpose), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Unbiased random string from an alphabet (rejection sampling). */
function randomFrom(alphabet: string, length: number): string {
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < limit && out.length < length) out += alphabet[b % alphabet.length];
    }
  }
  return out;
}

/** One-time recovery codes for two-step sign-in: "xxxxx-xxxxx", lowercase, no look-alikes (~50 bits each). */
export function recoveryCodes(n = 8): string[] {
  return Array.from({ length: n }, () => {
    const s = randomFrom("abcdefghjkmnpqrstuvwxyz23456789", 10);
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

/** Normalise a typed recovery code before hashing: lowercase, no spaces or dashes. */
export function normaliseRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[\s-]/g, "");
}

/** Strong temporary password: 12 chars, no look-alike characters, easy to read out on WhatsApp. */
export function tempPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(12);
  let out = "";
  for (let i = 0; i < 12; i++) out += alphabet[bytes[i] % alphabet.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}`;
}
