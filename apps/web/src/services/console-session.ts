import "server-only";
import { WorkOS } from "@workos-inc/node";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeJwt } from "jose";
import { cookies } from "next/headers";
import { cache } from "react";

export const sessionCookie = "__Host-nmt-session";
export const sessionLifetime = 3600;
export const cookieOptions = {
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "lax",
} as const;

export class SignInFailed extends Schema.TaggedError<SignInFailed>()(
  "SignInFailed",
  {},
) {}

export class MfaRequired extends Schema.TaggedError<MfaRequired>()(
  "MfaRequired",
  {},
) {}

const tokenClaims = Schema.Struct({
  sub: Schema.NonEmptyString,
  iat: Schema.Int,
  exp: Schema.Int,
  permissions: Schema.optional(Schema.Array(Schema.String)),
  amr: Schema.optional(Schema.Array(Schema.String)),
});

let client: WorkOS | undefined;

export function workos() {
  const apiHostname = process.env.WORKOS_API_HOSTNAME;
  const loopback = apiHostname === "127.0.0.1" || apiHostname === "localhost";
  client ??= new WorkOS({
    apiKey: process.env.WORKOS_API_KEY,
    clientId: process.env.WORKOS_CLIENT_ID,
    apiHostname,
    port: Number(process.env.WORKOS_API_PORT) || undefined,
    https: !loopback || process.env.WORKOS_API_HTTPS !== "false",
  });
  return client;
}

export function identityRequest<A>(request: () => Promise<A>) {
  return Effect.tryPromise({
    try: request,
    catch: () => new SignInFailed(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.fail(new SignInFailed()),
    }),
  );
}

export const authenticate = Effect.fn("authenticate")(function* (
  sessionData: string,
): Effect.fn.Return<UserInfo, SignInFailed | MfaRequired> {
  const result = yield* identityRequest(() =>
    workos()
      .userManagement.loadSealedSession({
        sessionData,
        cookiePassword: process.env.WORKOS_COOKIE_PASSWORD!,
      })
      .authenticate(),
  );
  if (
    !result.authenticated ||
    !result.sessionId ||
    !result.user?.id ||
    result.impersonator
  ) {
    return yield* new SignInFailed();
  }
  yield* checkSession(result);
  return result;
});

export const checkSession = Effect.fn("checkSession")(function* (
  identity: UserInfo,
) {
  // Only inspect claims after the WorkOS SDK has verified the JWT signature.
  const claims = yield* Effect.try({
    try: () =>
      Schema.decodeUnknownSync(tokenClaims)(decodeJwt(identity.accessToken)),
    catch: () => new SignInFailed(),
  });
  if (claims.sub !== identity.user.id) return yield* new SignInFailed();
  if (claims.permissions?.includes("admin") && !claims.amr?.includes("mfa")) {
    return yield* new MfaRequired();
  }

  // A signed access token can outlive a provider revocation. Check the exact
  // session on every request, including the callback before creating an account.
  const session = yield* identityRequest(async () => {
    const sessions = await workos().userManagement.listSessions(
      identity.user.id,
      { limit: 100 },
    );
    return sessions.data.find((item) => item.id === identity.sessionId);
  });
  if (
    !session ||
    session.userId !== identity.user.id ||
    session.status !== "active" ||
    session.endedAt !== null ||
    session.impersonator
  ) {
    return yield* new SignInFailed();
  }
  const expiresAt = yield* Schema.decodeUnknownEffect(
    Schema.DateTimeUtcFromString,
  )(session.expiresAt).pipe(Effect.mapError(() => new SignInFailed()));
  const now = yield* DateTime.now;
  const seconds = DateTime.toEpochMillis(now) / 1000;
  if (
    !DateTime.isGreaterThan(expiresAt, now) ||
    claims.iat > seconds ||
    seconds >= Math.min(claims.exp, claims.iat + sessionLifetime)
  ) {
    return yield* new SignInFailed();
  }
});

export const consoleSession = cache(async () => {
  const data = (await cookies()).get(sessionCookie)?.value;
  if (!data) return null;
  return Effect.runPromise(
    authenticate(data).pipe(Effect.catch(() => Effect.succeed(null))),
  );
});
