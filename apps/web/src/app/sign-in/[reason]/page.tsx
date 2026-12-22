import SignIn from "@/components/auth/signin";

export default async function SignInError({
  params,
}: {
  params: Promise<{ reason: string }>;
}) {
  const { reason } = await params;
  return (
    <main className="mx-auto grid min-h-screen w-full max-w-md content-center p-5">
      <div className="glass-panel space-y-4 p-6">
        {reason === "mfa" ? (
          <>
            <h1 className="text-xl font-semibold">Administrator sign-in</h1>
            <p className="text-sm text-muted-foreground">
              Log in with multi-factor authentication to use an administrator
              account.
            </p>
          </>
        ) : (
          <h1 className="text-xl font-semibold">
            {reason === "expired"
              ? "Your session ended. Log in again."
              : "Sign-in failed. Try again."}
          </h1>
        )}
        <SignIn />
      </div>
    </main>
  );
}
