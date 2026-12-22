"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function VerifyIdentity({
  onCancel,
  onVerified,
}: {
  onCancel: () => void;
  onVerified: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function verify(form: HTMLFormElement) {
    setPending(true);
    setError("");
    const code = new FormData(form).get("code");
    form.reset();
    const response = await fetch("/api/auth/step-up", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    }).catch(() => null);
    setPending(false);
    if (response?.status === 204) {
      onVerified();
    } else if (response?.status === 401) {
      window.location.reload();
    } else if (response?.status === 412) {
      setError("Set up an authenticator app in WorkOS, then try again.");
    } else {
      setError(
        response?.status === 403
          ? "Check the code and try again."
          : "Verification unavailable. Try again.",
      );
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Verify your identity</DialogTitle>
          <DialogDescription>
            Enter the six-digit code from your authenticator app to continue.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void verify(event.currentTarget);
          }}
        >
          <label className="block space-y-2 text-sm font-medium">
            Authenticator code
            <Input
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              disabled={pending}
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Verifying…" : "Verify"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
