"use client";

import { useActionState } from "react";
import { verifyMfaAction } from "@/actions/auth";
import { Button, Input, Label } from "@/components/ui";

export function VerifyForm() {
  const [state, action, pending] = useActionState(verifyMfaAction, {});
  return (
    <form action={action} className="space-y-4">
      <div>
        <Label htmlFor="code">Code</Label>
        <Input id="code" name="code" autoComplete="one-time-code" inputMode="text" autoCapitalize="none" required autoFocus maxLength={20} />
      </div>
      {state.error && <p role="alert" className="text-sm text-red-600">{state.error}</p>}
      <Button type="submit" className="w-full" disabled={pending}>{pending ? "Checking…" : "Sign in"}</Button>
    </form>
  );
}
