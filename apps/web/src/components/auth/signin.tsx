import { buttonVariants } from "../ui/button";

const SignIn = async () => {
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
