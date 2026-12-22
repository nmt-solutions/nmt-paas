import { ArrowUpRight } from "lucide-react";
import { buttonVariants } from "../ui/button";
import activation from "@/config/activation.json";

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
