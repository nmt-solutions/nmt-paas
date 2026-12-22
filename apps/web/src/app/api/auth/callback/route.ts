import { handleAuth } from "@workos-inc/authkit-nextjs";
import { NextResponse } from "next/server";
import * as Effect from "effect/Effect";
import { AccountUnavailable, accountPlan } from "@/services/account";

export const GET = handleAuth({
  async onSuccess({ user }) {
    await Effect.runPromise(accountPlan(user.id));
  },
  onError({ error, request }) {
    // AuthKit saves the verified session before onSuccess. Retry persistence
    // through Account without replaying the single-use authorization code.
    if (error instanceof AccountUnavailable) {
      return NextResponse.redirect(new URL("/account", request.url));
    }
    return NextResponse.json({ error: "Unable to sign in." }, { status: 400 });
  },
});
