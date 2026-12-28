import "server-only";
import { createHmac } from "node:crypto";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import { WorkOS } from "@workos-inc/node";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeJwt } from "jose";
import { cookies } from "next/headers";
import { cache } from "react";
import settings from "@/config/session.json";
import { sessionCookie } from "@/config/session-cookies";

export const sessionLifetime = settings.sessionSeconds;

export class SignInFailed extends Schema.TaggedError<SignInFailed>()(
  "SignInFailed",
  {},
) {}

export class MfaRequired extends Schema.TaggedError<MfaRequired>()(
  "MfaRequired",
  {},
) {}

class SessionUnavailable extends Schema.TaggedError<SessionUnavailable>()(
  "SessionUnavailable",
  {},
) {}

const unavailable = Effect.mapError(() => new SessionUnavailable());

const tokenClaims = Schema.Struct({
  sub: Schema.NonEmptyString,
  sid: Schema.NonEmptyString,
  iat: Schema.Int,
  exp: Schema.Int,
  permissions: Schema.optional(Schema.Array(Schema.String)),
  amr: Schema.optional(Schema.Array(Schema.String)),
});

export const loginState = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/),
);
const authorization = Schema.Struct({
  url: Schema.NonEmptyString,
  state: loginState,
  codeVerifier: Schema.NonEmptyString,
});
const providerSession = Schema.Struct({
  id: Schema.NonEmptyString,
  userId: Schema.NonEmptyString,
  status: Schema.Literal("active"),
  endedAt: Schema.Null,
  impersonator: Schema.optional(Schema.Null),
  createdAt: Schema.DateTimeUtcFromString,
  expiresAt: Schema.DateTimeUtcFromString,
});
const controlBinding = Schema.Struct({
  epoch: Schema.NullOr(Schema.String.check(Schema.isUUID())),
});

let client: WorkOS | undefined;

export function workos() {
  client ??= new WorkOS({
    ...settings.workosConnection,
    apiKey: process.env.WORKOS_API_KEY,
    clientId: process.env.WORKOS_CLIENT_ID,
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

// Read through the fenced management pool on every seal and unseal. Only an
// explicitly unenrolled local database can use the original cookie password.
export const cookiePassword = Effect.fnUntraced(function* (
  purpose: "session" | "verification",
) {
  const root = process.env.WORKOS_COOKIE_PASSWORD;
  if (!root) {
    return yield* new SignInFailed();
  }
  const { rows } = yield* identityRequest(() =>
    database.execute(sql`select epoch from "ControlPlane" where singleton`),
  );
  const { epoch } = yield* Schema.decodeUnknownEffect(controlBinding)(
    rows[0],
  ).pipe(Effect.mapError(() => new SignInFailed()));
  if (epoch === null) {
    return root;
  }
  return createHmac("sha256", root)
    .update("nmt/" + purpose + "/" + epoch)
    .digest("hex");
});

function provider(signal: AbortSignal) {
  // The SDK has its own timeout. Also cancel in-flight HTTP when the request
  // scope closes, including a timeout while reading the response body.
  let scoped: WorkOS | undefined;
  function sdk() {
    scoped ??= new WorkOS({
      ...settings.workosConnection,
      apiKey: process.env.WORKOS_API_KEY,
      clientId: process.env.WORKOS_CLIENT_ID,
      timeout: 5000,
      fetchFn: (input, init) =>
        fetch(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([signal, init.signal])
            : signal,
        }),
    });
    return scoped;
  }

  return {
    login: (choice?: { email: string; method: "email" | "google" }) =>
      identityRequest(() =>
        sdk().userManagement.getAuthorizationUrlWithPKCE({
          provider: choice?.method === "google" ? "GoogleOAuth" : "authkit",
          loginHint: choice?.method === "email" ? choice.email : undefined,
          prompt:
            choice?.method === "google"
              ? "select_account"
              : choice
                ? "login"
                : undefined,
          redirectUri: process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI!,
        }),
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(authorization)),
        Effect.mapError(() => new SignInFailed()),
      ),
    exchange: Effect.fnUntraced(function* (code: string, codeVerifier: string) {
      const password = yield* cookiePassword("session");
      const result = yield* identityRequest(() =>
        sdk().userManagement.authenticateWithCode({
          code,
          codeVerifier,
          session: { sealSession: true, cookiePassword: password },
        }),
      );
      if (!Schema.is(Schema.NonEmptyString)(result.sealedSession)) {
        return yield* new SignInFailed();
      }
      return result.sealedSession;
    }),
    // Reuse the SDK's signing-key cache, never a verified user or seal.
    unseal: (sessionData: string, password: string) =>
      identityRequest(() =>
        workos()
          .userManagement.loadSealedSession({
            sessionData,
            cookiePassword: password,
          })
          .authenticate(),
      ),
    refresh: (sessionData: string, cookiePassword: string) =>
      identityRequest(() =>
        sdk()
          .userManagement.loadSealedSession({ sessionData, cookiePassword })
          .refresh(),
      ).pipe(unavailable),
    user: (userId: string) =>
      identityRequest(() => sdk().userManagement.getUser(userId)),
    session: (userId: string, sessionId: string) =>
      identityRequest(async () => {
        const sessions = await sdk().userManagement.listSessions(userId, {
          limit: 100,
        });
        return sessions.data.find((item) => item.id === sessionId);
      }),
    revoke: (sessionId: string) =>
      identityRequest(() => sdk().userManagement.revokeSession({ sessionId })),
    authenticator: (userId: string) =>
      identityRequest(async () => {
        const factors = await sdk().multiFactorAuth.listUserAuthFactors({
          userId,
        });
        return factors.data.find(
          (item) => item.userId === userId && item.type === "totp",
        );
      }),
    challenge: (authenticationFactorId: string) =>
      identityRequest<unknown>(() =>
        sdk().multiFactorAuth.challengeFactor({ authenticationFactorId }),
      ),
    verify: (authenticationChallengeId: string, code: string) =>
      identityRequest<unknown>(() =>
        sdk().multiFactorAuth.verifyChallenge({
          authenticationChallengeId,
          code,
        }),
      ),
  };
}

export class ConsoleIdentity extends Context.Service<
  ConsoleIdentity,
  ReturnType<typeof provider>
>()("web/services/ConsoleIdentity") {
  static readonly layer = Layer.effect(
    ConsoleIdentity,
    Effect.gen(function* () {
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      return provider(controller.signal);
    }),
  );
}

export const authenticate = Effect.fn("authenticate")(function* (
  sessionData: string,
) {
  const identity = yield* ConsoleIdentity;
  const password = yield* cookiePassword("session").pipe(unavailable);
  const result = yield* identity
    .unseal(sessionData, password)
    .pipe(unavailable);
  if (
    !result.authenticated ||
    !result.sessionId ||
    !result.user?.id ||
    result.impersonator
  ) {
    return yield* new SignInFailed();
  }
  const session: UserInfo = result;
  const timing = yield* verifySession(session);
  return { session, ...timing };
});

export function needsOperatorVerification(permissions?: readonly string[]) {
  return !!permissions?.some(
    (value) => value === "admin" || value === "nodes:manage",
  );
}

function readClaims(accessToken: string) {
  return Effect.try({
    try: () => Schema.decodeUnknownSync(tokenClaims)(decodeJwt(accessToken)),
    catch: () => new SignInFailed(),
  });
}

function renewAt(claims: typeof tokenClaims.Type) {
  // Leave a little time for the request to reach the route on a cold start.
  const lead = Math.min(30, Math.floor((claims.exp - claims.iat) / 5));
  return claims.exp - lead;
}

const verifySession = Effect.fn("checkSession")(function* (identity: UserInfo) {
  // Only grant access after the WorkOS SDK has verified the JWT signature.
  const claims = yield* readClaims(identity.accessToken);
  if (claims.sub !== identity.user.id || claims.sid !== identity.sessionId) {
    return yield* new SignInFailed();
  }

  for (const permission of ["admin", "nodes:manage"]) {
    const granted = claims.permissions?.includes(permission) ?? false;
    if (granted !== (identity.permissions?.includes(permission) ?? false)) {
      return yield* new SignInFailed();
    }
  }
  if (
    claims.permissions?.includes("nodes:manage") &&
    !identity.user.emailVerified
  ) {
    return yield* new SignInFailed();
  }
  if (
    needsOperatorVerification(claims.permissions) &&
    !claims.amr?.includes("mfa")
  ) {
    return yield* new MfaRequired();
  }

  // A signed access token can outlive a provider revocation. Check the exact
  // session on every request, including the callback before creating an account.
  const provider = yield* ConsoleIdentity;
  const current = yield* provider
    .session(identity.user.id, identity.sessionId)
    .pipe(unavailable);
  const session = yield* Schema.decodeUnknownEffect(providerSession)(
    current,
  ).pipe(Effect.mapError(() => new SignInFailed()));
  if (session.userId !== identity.user.id || session.id !== claims.sid) {
    return yield* new SignInFailed();
  }

  // A refresh advances iat. Anchor the console limit to the provider session.
  const seconds = DateTime.toEpochSeconds(yield* DateTime.now);
  const deadline = Math.min(
    DateTime.toEpochSeconds(session.createdAt) + sessionLifetime,
    DateTime.toEpochSeconds(session.expiresAt),
    claims.iat + sessionLifetime,
  );
  if (claims.iat > seconds || seconds >= Math.min(claims.exp, deadline)) {
    return yield* new SignInFailed();
  }
  return { renewAt: renewAt(claims), deadline };
});

// Only the SDK can open the previous seal. Its expired claims are useful for
// continuity checks, never as credentials for an authenticated request.
const renew = Effect.fn("renewConsoleSession")(function* (sessionData: string) {
  const password = yield* cookiePassword("session").pipe(unavailable);
  const previous = yield* identityRequest(() =>
    workos().userManagement.getSessionFromCookie({
      sessionData,
      cookiePassword: password,
    }),
  );
  if (!previous?.user?.id || !previous.refreshToken || previous.impersonator) {
    return yield* new SignInFailed();
  }
  const claims = yield* readClaims(previous.accessToken);
  const now = DateTime.toEpochSeconds(yield* DateTime.now);
  if (claims.sub !== previous.user.id || now >= claims.iat + sessionLifetime) {
    return yield* new SignInFailed();
  }
  const scheduled = renewAt(claims);
  if (now < scheduled) {
    return {
      renewAt: scheduled,
      sealedSession: null,
      maxAge: claims.iat + sessionLifetime - now,
    };
  }

  const provider = yield* ConsoleIdentity;
  const refreshed = yield* provider.refresh(sessionData, password);
  if (!refreshed.authenticated || !refreshed.sealedSession) {
    return yield* new SignInFailed();
  }
  // refresh() exchanges credentials. authenticate() also checks the signature,
  // operator MFA, current control epoch, revocation and original session limit.
  const verified = yield* authenticate(refreshed.sealedSession);
  if (
    verified.session.user.id !== claims.sub ||
    verified.session.sessionId !== claims.sid ||
    verified.session.organizationId !== previous.organizationId
  ) {
    return yield* new SignInFailed();
  }
  return {
    renewAt: verified.renewAt,
    sealedSession: refreshed.sealedSession,
    maxAge: verified.deadline - DateTime.toEpochSeconds(yield* DateTime.now),
  };
});

function exchangeSession(sessionData: string) {
  return Effect.runPromise(
    renew(sessionData).pipe(
      Effect.provide(ConsoleIdentity.layer),
      Effect.match({
        onSuccess: (renewed) => renewed,
        onFailure: (error) =>
          error._tag === "SessionUnavailable" ? ("unavailable" as const) : null,
      }),
    ),
  );
}

// Concurrent page and API requests can arrive with the same rotating token.
// Share only the exchange in progress. Every route still checks its own session.
const renewing = new Map<string, ReturnType<typeof exchangeSession>>();

export function renewConsoleSession(sessionData: string) {
  const pending = renewing.get(sessionData);
  if (pending) return pending;
  const exchange = exchangeSession(sessionData).finally(() => {
    renewing.delete(sessionData);
  });
  renewing.set(sessionData, exchange);
  return exchange;
}

export const readSessionState = Effect.gen(function* () {
  const data = (yield* Effect.promise(() => cookies())).get(
    sessionCookie,
  )?.value;
  if (!data) {
    return null;
  }
  return yield* authenticate(data).pipe(
    Effect.map(({ session }) => session),
    Effect.catchTag("SessionUnavailable", () =>
      Effect.succeed("unavailable" as const),
    ),
    Effect.catch(() => Effect.succeed(null)),
  );
});

export const readConsoleSession = readSessionState.pipe(
  Effect.map((state) => (state === "unavailable" ? null : state)),
);

// Compatibility boundaries for server components and existing live streams.
export const consoleSessionState = cache(() =>
  Effect.runPromise(
    readSessionState.pipe(Effect.provide(ConsoleIdentity.layer)),
  ),
);

export async function consoleSession() {
  const state = await consoleSessionState();
  return state === "unavailable" ? null : state;
}

export function checkSession(identity: UserInfo) {
  return verifySession(identity).pipe(
    Effect.asVoid,
    Effect.provide(ConsoleIdentity.layer),
  );
}
