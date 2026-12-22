import { buttonVariants } from "../ui/button";
import activation from "@/config/activation.json";

const SignIn = async () => {
  if (!activation.workos) {
    return (
      <span className="text-sm text-muted-foreground">Sign-in unavailable</span>
    );
  }

  // AuthKit starts a cross-origin redirect that requires a document navigation.
  return (
    <a
      href="/api/auth/login"
      className={buttonVariants({ variant: "default", size: "sm" })}
    >
      Log in
    </a>
  );
};

export default SignIn;
