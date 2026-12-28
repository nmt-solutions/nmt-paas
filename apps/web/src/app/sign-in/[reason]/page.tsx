import SignIn, { SwitchAccount } from "@/components/auth/signin";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { consoleSession } from "@/services/console-session";

function ChooseAccount({
  current,
  reason,
}: {
  current?: string;
  reason: string;
}) {
  return (
    <>
      <h1 className="text-xl font-semibold">Use another account</h1>
      {current && (
        <p className="text-sm wrap-anywhere text-muted-foreground">
          Signed in as {current}
        </p>
      )}
      {reason === "different-account" && (
        <p role="alert" className="text-sm">
          A different account was returned. Sign in with the email you enter
          below.
        </p>
      )}
      {reason === "different-email" && (
        <p role="alert" className="text-sm">
          Enter a different email address.
        </p>
      )}
      <form
        action="/api/auth/logout?switch=1"
        method="post"
        className="space-y-3"
      >
        <label className="block space-y-1.5 text-sm font-medium">
          <span>Email</span>
          <Input
            type="email"
            name="email"
            required
            maxLength={254}
            autoComplete="off"
          />
        </label>
        <Button type="submit" name="method" value="email" className="w-full">
          Switch account
        </Button>
        <Button
          type="submit"
          name="method"
          value="google"
          variant="outline"
          className="w-full"
        >
          Choose a Google account
        </Button>
      </form>
      <a
        className="block text-center text-sm text-muted-foreground hover:underline"
        href={current ? "/dashboard" : "/"}
      >
        Cancel
      </a>
    </>
  );
}

export default async function SignInError({
  params,
}: {
  params: Promise<{ reason: string }>;
}) {
  const { reason } = await params;
  const choosing = ["switch", "different-account", "different-email"].includes(
    reason,
  );
  const current = choosing ? await consoleSession() : null;
  return (
    <main className="mx-auto grid min-h-screen w-full max-w-md content-center p-5">
      <div className="glass-panel space-y-4 p-6">
        {choosing ? (
          <ChooseAccount current={current?.user.email} reason={reason} />
        ) : reason === "signed-out" ? (
          <>
            <h1 className="text-xl font-semibold">Signed out on this device</h1>
            <p className="text-sm text-muted-foreground">
              We couldn’t confirm sign-out with WorkOS. Check your active
              sessions.
            </p>
          </>
        ) : reason === "mfa" ? (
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
        {!choosing && (
          <div className="flex flex-wrap items-center gap-3">
            {reason !== "signed-out" && <SignIn />}
            <SwitchAccount />
          </div>
        )}
      </div>
    </main>
  );
}
