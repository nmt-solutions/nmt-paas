"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button, buttonVariants } from "../ui/button";
import { Spinner } from "../ui/spinner";
import activation from "@/config/activation.json";

export const switchAccountPath = "/sign-in/switch";

export function SessionRetry() {
  const [pending, setPending] = useState(false);
  return (
    <main className="mx-auto grid min-h-screen w-full max-w-md content-center p-5">
      <div className="glass-panel space-y-4 p-6">
        <h1 className="text-xl font-semibold">Couldn’t verify your session</h1>
        <p className="text-sm text-muted-foreground">
          The sign-in service is temporarily unavailable. Try again in a moment.
        </p>
        <Button
          disabled={pending}
          onClick={() => {
            setPending(true);
            window.location.reload();
          }}
        >
          {pending && <Spinner />}
          {pending ? "Checking…" : "Try again"}
        </Button>
      </div>
    </main>
  );
}

// These links need full document navigation, so Next's link status doesn't apply.
function AuthLink({
  href,
  className,
  pendingLabel,
  children,
}: {
  href: string;
  className: string;
  pendingLabel: string;
  children: ReactNode;
}) {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const restore = () => setPending(false);
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  return (
    <a
      href={href}
      className={className}
      aria-busy={pending}
      aria-label={pending ? pendingLabel : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
          return;
        setPending(true);
      }}
    >
      {pending ? (
        <>
          <Spinner />
          <span className="max-sm:hidden">{pendingLabel}</span>
          <span className="sm:hidden">Opening…</span>
        </>
      ) : (
        children
      )}
    </a>
  );
}

export function SwitchAccount() {
  if (!activation.workos) return null;
  return (
    <AuthLink
      href={switchAccountPath}
      pendingLabel="Opening accounts…"
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      Switch account
    </AuthLink>
  );
}

export default function SignIn() {
  if (!activation.workos) {
    return (
      <span className="text-sm text-muted-foreground">Sign-in unavailable</span>
    );
  }

  return (
    <AuthLink
      href="/api/auth/login"
      pendingLabel="Opening sign-in…"
      className={buttonVariants()}
    >
      Log in <ArrowUpRight className="size-4" />
    </AuthLink>
  );
}
