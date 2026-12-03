import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readMfa } from "@/lib/auth";
import { VerifyForm } from "./verify-form";

export const metadata: Metadata = { title: "Enter your code" };

/** Second sign-in step for accounts with two-step sign-in (D-023). */
export default async function VerifyPage() {
  const pending = await readMfa();
  if (!pending) redirect("/login");
  return (
    <>
      <h1 className="mb-1 text-lg font-semibold">Enter your code</h1>
      <p className="mb-5 text-sm text-muted">
        Open your authenticator app and type the 6-digit code for Vault Media House. Lost the phone? Type one of your recovery codes instead.
      </p>
      <VerifyForm />
      <Link href="/login" className="mt-4 block text-center text-sm text-muted hover:underline">Start again</Link>
    </>
  );
}
