import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { requireUser } from "@/lib/auth";
import { otpauthUri } from "@/lib/totp";
import { pendingSecret } from "@/server/two-factor";
import { confirmTotpSetupAction, startTotpSetupAction } from "@/actions/auth";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Input } from "@/components/ui";

export const metadata: Metadata = { title: "Two-step sign-in" };

/**
 * Admins must turn on two-step sign-in before using the admin pages (D-023).
 * Step 1 makes a secret, step 2 scans it into an authenticator app and confirms with a code.
 */
export default async function SetupTwoFactorPage() {
  const user = await requireUser({ allowNo2fa: true });
  if (user.role !== "admin") redirect("/portal");

  const secret = pendingSecret(user);
  const uri = secret ? otpauthUri("Vault Media House", user.username, secret) : null;
  // The SVG comes from the qrcode library and only encodes our own otpauth link.
  const qr = uri ? await QRCode.toString(uri, { type: "svg", margin: 1, width: 200 }) : null;

  return (
    <>
      <h1 className="mb-1 text-lg font-semibold">Two-step sign-in</h1>
      {user.totpEnabledAt ? (
        <p className="mb-5 text-sm text-muted">Two-step sign-in is on for this account.</p>
      ) : (
        <p className="mb-5 text-sm text-muted">
          Admin accounts need a code from your phone as well as the password. Install an authenticator app (Google Authenticator,
          Microsoft Authenticator or 1Password), then continue.
        </p>
      )}

      {!user.totpEnabledAt && !secret && (
        <form action={startTotpSetupAction}>
          <Button type="submit" className="w-full">Show my QR code</Button>
        </form>
      )}

      {!user.totpEnabledAt && secret && qr && (
        <div className="space-y-4">
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>In the app, tap “Add” and scan this code.</li>
            <li>Type the 6-digit code the app shows.</li>
          </ol>
          <div className="mx-auto w-[200px]" dangerouslySetInnerHTML={{ __html: qr }} />
          <details className="text-xs text-muted">
            <summary className="cursor-pointer">Can’t scan? Type this key instead</summary>
            <code className="mt-1 block break-all rounded bg-slate-50 p-2 font-mono text-sm text-slate-800">{secret.match(/.{1,4}/g)?.join(" ")}</code>
          </details>
          <ActionForm action={confirmTotpSetupAction} className="space-y-3">
            <Input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" placeholder="123456" required />
            <SubmitButton className="w-full">Turn on two-step sign-in</SubmitButton>
          </ActionForm>
          <form action={startTotpSetupAction}>
            <button type="submit" className="w-full text-center text-xs text-muted hover:underline">Make a new QR code</button>
          </form>
        </div>
      )}

      <Link href="/admin" className="mt-4 block text-center text-sm text-muted hover:underline">
        {user.totpEnabledAt ? "Go to Admin" : "After saving your recovery codes: go to Admin"}
      </Link>
    </>
  );
}
