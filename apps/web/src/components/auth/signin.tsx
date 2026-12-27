import { ArrowUpRight } from "lucide-react";
import { buttonVariants } from "../ui/button";
import activation from "@/config/activation.json";

export const switchAccountPath = "/sign-in/switch";

export function SwitchAccount() {
  if (!activation.workos) return null;
  return (
    <a
      href={switchAccountPath}
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      Switch account
    </a>
  );
}

export default function SignIn() {
  if (!activation.workos) {
    return (
      <span className="text-sm text-muted-foreground">Sign-in unavailable</span>
    );
  }

  // AuthKit starts a cross-origin redirect that requires a document navigation.
  return (
    <a href="/api/auth/login" className={buttonVariants()}>
      Log in <ArrowUpRight className="size-4" />
    </a>
  );
}
