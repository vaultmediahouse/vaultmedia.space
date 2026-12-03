/**
 * Regression tests for the 29 Nov 2026 security review fixes (D-023, v0.4.1).
 * Pure functions only; the database-backed parts are in security-integration.test.ts.
 */
import { describe, expect, it } from "vitest";
import { renderMarkdown, safeHref } from "@/lib/markdown";
import { escapeMarkdown, renderTemplate } from "@/lib/templates";
import { safeNextPath } from "@/lib/safe-redirect";
import { poolConnection } from "@/db/url";
import { base32Decode, base32Encode, newTotpSecret, otpauthUri, timeStep, totpCode, verifyTotp } from "@/lib/totp";
import { normaliseRecoveryCode, open, recoveryCodes, seal } from "@/lib/crypto";

/** No executable markup: no raw tags other than the ones the renderer writes, no event handlers, no js: URLs. */
function assertInert(html: string) {
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/<(?!\/?(p|a|strong|em|code|pre|img|br|h[1-6]|ul|ol|li|table|thead|tbody|tr|th|td|blockquote|hr|del)\b)[a-z]/i);
  // An event-handler attribute would appear as ` onxxx=` inside a tag. Quoted attribute values
  // are blanked first: escaped text inside alt="…" is harmless and must not count.
  for (const tag of html.match(/<[^>]+>/g) ?? []) expect(tag.replace(/"[^"]*"/g, '""')).not.toMatch(/\son[a-z]+\s*=/i);
  expect(html).not.toMatch(/(href|src)="\s*(javascript|data|vbscript):/i);
}

describe("finding 1: markdown renderer XSS", () => {
  const payloads = [
    "[<img src=x onerror=alert(1)>](https://a.com)",
    "[<svg onload=alert(1)>](https://a.com)",
    '[x](https://a.com" onmouseover="alert(1))',
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x](&#106;avascript:alert(1))",
    "[x](data:text/html,<script>alert(1)</script>)",
    '[x](https://a.com "t" onclick="alert(1)")',
    "<script>alert(1)</script>",
    "hi <img src=x onerror=alert(1)> there",
    '![a" onerror="alert(1)](https://x.com/a.png)',
    "![a](javascript:alert(1))",
    "<a href=javascript:alert(1)>x</a>",
    "**<iframe src=//evil>**",
    "| a |\n|---|\n| <img src=x onerror=alert(1)> |",
  ];
  it.each(payloads)("renders %j inert", (p) => assertInert(renderMarkdown(p)));

  it("escapes link text instead of outputting it raw (the original bug)", () => {
    expect(renderMarkdown("[<b>x</b>](https://a.com)")).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
  it("still renders normal formatting inside links", () => {
    expect(renderMarkdown("[**ok**](https://ok.com)")).toContain('<a href="https://ok.com"');
    expect(renderMarkdown("[**ok**](https://ok.com)")).toContain("<strong>ok</strong>");
  });
  it("escapes quotes in attributes", () => {
    expect(renderMarkdown('[x](https://a.com "t\\" onclick=\\"y")')).toContain('title="t&quot; onclick=&quot;y"');
  });
  it("only allows safe link targets", () => {
    expect(safeHref("https://a.com")).toBe("https://a.com");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeHref("/portal")).toBe("/portal");
    expect(safeHref("//evil.com")).toBeNull();
    expect(safeHref("/\\evil.com")).toBeNull();
    expect(safeHref("javascript:alert(1)")).toBeNull();
  });
});

describe("finding 1: template variables are literal", () => {
  const evil = 'Acme [click](javascript:alert(1)) <img src=x onerror=alert(1)> *x* & "q"';
  it("a hostile client name cannot become a link, tag or formatting", () => {
    const html = renderMarkdown(renderTemplate("**And:** {{client_name}}", { client_name: evil }));
    assertInert(html);
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("<em>");
    expect(html).toContain("[click](javascript:alert(1))");
  });
  it("normal values look unchanged once rendered", () => {
    const html = renderMarkdown(renderTemplate("{{bank_details}} {{lead_rate}}", { bank_details: "A/c: 1234\nIFSC: SBIN0001 (Main)", lead_rate: "₹1,200.00" }));
    expect(html).toContain("A/c: 1234<br>IFSC: SBIN0001 (Main) ₹1,200.00");
  });
  it("escapes every markdown control character", () => {
    expect(escapeMarkdown("[a](b)")).toBe("\\[a\\]\\(b\\)");
    expect(escapeMarkdown("<x>")).toBe("\\<x\\>");
  });
  it("leaves unknown or empty variables visible", () => {
    expect(renderTemplate("{{nope}} {{client_name}}", { client_name: "" })).toBe("{{nope}} {{client_name}}");
  });
});

describe("finding 4: open redirect after sign-in", () => {
  it.each(["/\\evil.example", "/\\/evil.example", "//evil.example", "https://evil.example", "/%5Cevil", "\\evil", "", "admin", "/\t/evil.example", "/ /evil", "javascript:alert(1)"])(
    "rejects %j",
    (n) => {
      const r = safeNextPath(n);
      // %5C is a literal "%5C" in a path (not a backslash) and stays on our site; everything else is refused.
      if (r !== null) expect(new URL(r, "https://www.vaultmedia.space").origin).toBe("https://www.vaultmedia.space");
      if (n !== "/%5Cevil") expect(r).toBeNull();
    },
  );
  it("keeps normal paths with query and hash", () => {
    expect(safeNextPath("/portal/documents/abc?x=1#top")).toBe("/portal/documents/abc?x=1#top");
    expect(safeNextPath("/admin")).toBe("/admin");
  });
});

describe("finding 5: database TLS is verified", () => {
  it("upgrades sslmode=require to verify-full and turns certificate checks on", () => {
    const c = poolConnection("postgres://u:p@ep-x.ap-southeast-1.aws.neon.tech/db?sslmode=require&channel_binding=require");
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
    const u = new URL(c.connectionString);
    expect(u.searchParams.get("sslmode")).toBe("verify-full");
    expect(u.searchParams.get("channel_binding")).toBe("require");
  });
  it.each(["prefer", "no-verify", "verify-ca"])("never weakens sslmode=%s", (m) => {
    const c = poolConnection(`postgres://u:p@h/db?sslmode=${m}`);
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
    expect(new URL(c.connectionString).searchParams.get("sslmode")).toBe("verify-full");
  });
  it("ssl=no-verify in the URL cannot switch checks off", () => {
    const c = poolConnection("postgres://u:p@h/db?ssl=no-verify");
    expect(c.ssl).toEqual({ rejectUnauthorized: true });
    expect(new URL(c.connectionString).searchParams.has("ssl")).toBe(false);
  });
  it("leaves local URLs without TLS alone", () => {
    expect(poolConnection("postgres://me@localhost:5432/vaultportal")).toEqual({ connectionString: "postgres://me@localhost:5432/vaultportal" });
    expect(poolConnection("postgres://me@localhost/x?sslmode=disable").ssl).toBeUndefined();
  });
});

describe("finding 3: TOTP (RFC 6238)", () => {
  // RFC 6238 Appendix B, SHA-1 secret "12345678901234567890". 8-digit codes there; we use the last 6.
  const rfcSecret = base32Encode(Buffer.from("12345678901234567890"));
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("matches the RFC test vector at t=%i", (t, code) => {
    expect(totpCode(rfcSecret, Math.floor(t / 30))).toBe(code);
  });
  it("base32 round-trips", () => {
    const b = Buffer.from("any bytes ÿ\u0000");
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
  });
  it("accepts one step of clock drift but not two", () => {
    const s = newTotpSecret();
    const now = 1_800_000_000_000;
    const step = timeStep(now);
    expect(verifyTotp(s, totpCode(s, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(s, totpCode(s, step + 1), { now })).toBe(step + 1);
    expect(verifyTotp(s, totpCode(s, step - 2), { now })).toBeNull();
  });
  it("refuses a code that was already used (replay)", () => {
    const s = newTotpSecret();
    const now = 1_800_000_000_000;
    const code = totpCode(s, timeStep(now));
    const used = verifyTotp(s, code, { now })!;
    expect(verifyTotp(s, code, { now, lastStep: used })).toBeNull();
  });
  it("rejects malformed input", () => {
    const s = newTotpSecret();
    expect(verifyTotp(s, "12345")).toBeNull();
    expect(verifyTotp(s, "abcdef")).toBeNull();
  });
  it("builds an otpauth link apps can read", () => {
    const u = otpauthUri("Vault Media House", "chief", "ABCDEF");
    expect(u).toMatch(/^otpauth:\/\/totp\/Vault%20Media%20House%3Achief\?/);
    expect(u).toContain("secret=ABCDEF");
  });
});

describe("finding 3: secret storage and recovery codes", () => {
  it("seal/open round-trips and is bound to its purpose", () => {
    const sealed = seal("JBSWY3DPEHPK3PXP", "totp");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(open(sealed, "totp")).toBe("JBSWY3DPEHPK3PXP");
    expect(open(sealed, "other")).toBeNull();
  });
  it("detects tampering", () => {
    const parts = seal("secret", "totp").split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(open(parts.join("."), "totp")).toBeNull();
    expect(open("garbage", "totp")).toBeNull();
  });
  it("makes 8 distinct readable recovery codes", () => {
    const codes = recoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(normaliseRecoveryCode(" ABCDE-fghjk ")).toBe("abcdefghjk");
  });
});
