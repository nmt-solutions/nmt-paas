import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import settings from "@/config/session.json";
import {
  cookieOptions,
  identityRequest,
  workos,
} from "@/services/console-session";

export const GET = async () => {
  const login = identityRequest(() =>
    workos().userManagement.getAuthorizationUrlWithPKCE({
      provider: "authkit",
      redirectUri: process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI!,
    }),
  );
  return Effect.runPromise(
    login.pipe(
      Effect.match({
        onFailure: () =>
          new NextResponse("Sign-in is unavailable. Try again.", {
            status: 503,
          }),
        onSuccess: ({ url, state, codeVerifier }) => {
          const response = NextResponse.redirect(url);
          response.cookies.set(`__Host-nmt-login-${state}`, codeVerifier, {
            ...cookieOptions,
            maxAge: settings.loginSeconds,
          });
          return response;
        },
      }),
    ),
  );
};
