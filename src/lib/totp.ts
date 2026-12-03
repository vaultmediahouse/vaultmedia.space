import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Time-based one-time passwords (RFC 6238, the standard used by Google Authenticator, Microsoft
 * Authenticator, 1Password, Authy…): SHA-1, 6 digits, 30-second steps. Pure functions, no
 * database; the caller stores the secret (encrypted) and the last accepted step (D-023).
 */
export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Invalid base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random secret (160 bits, the RFC's recommended size), base32 for authenticator apps. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function timeStep(now: number = Date.now()): number {
  return Math.floor(now / 1000 / TOTP_PERIOD);
}

/** The 6-digit code for a given step (HOTP, RFC 4226 dynamic truncation). */
export function totpCode(secretB32: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secretB32)).update(counter).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/**
 * Check a typed code. Accepts the current step and one step either side (phone clocks drift),
 * but never a step at or before `lastStep`, so a code that was already used cannot be replayed.
 * Returns the matching step (store it as the new lastStep) or null.
 */
export function verifyTotp(
  secretB32: string,
  code: string,
  opts: { now?: number; lastStep?: number | null; window?: number } = {},
): number | null {
  const typed = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(typed)) return null;
  const current = timeStep(opts.now);
  const window = opts.window ?? 1;
  let match: number | null = null;
  for (let s = current - window; s <= current + window; s++) {
    const expected = Buffer.from(totpCode(secretB32, s));
    // Compare every candidate (no early exit) so timing does not reveal which step matched.
    if (timingSafeEqual(expected, Buffer.from(typed)) && match === null) match = s;
  }
  if (match === null) return null;
  if (opts.lastStep != null && match <= opts.lastStep) return null;
  return match;
}

/** otpauth:// link that authenticator apps read from the QR code. */
export function otpauthUri(issuer: string, account: string, secretB32: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const q = new URLSearchParams({ secret: secretB32, issuer, algorithm: "SHA1", digits: String(TOTP_DIGITS), period: String(TOTP_PERIOD) });
  return `otpauth://totp/${label}?${q.toString()}`;
}
