import "server-only";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { sealData, unsealData } from "iron-session";
import { cookies } from "next/headers";
import settings from "@/config/session.json";
import { cookiePassword, identityRequest, workos } from "./console-session";

export const verificationCookie = "__Host-nmt-verification";
export const verificationSeconds = settings.verificationSeconds;

const proof = Schema.Struct({
  userId: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  expiresAt: Schema.Int,
});

const verificationInput = Schema.Struct({
  code: Schema.String.check(Schema.isPattern(/^\d{6}$/)),
});

class AuthenticatorRequired extends Schema.TaggedError<AuthenticatorRequired>()(
  "AuthenticatorRequired",
  {},
) {}

class InvalidCode extends Schema.TaggedError<InvalidCode>()(
  "InvalidCode",
  {},
) {}

export const verifyAdministrator = Effect.fn("verifyAdministrator")(function* (
  session: UserInfo,
  input: unknown,
) {
  const { code } = yield* Schema.decodeUnknownEffect(verificationInput)(input);
  const userId = session.user.id;
  const factors = yield* identityRequest(() =>
    workos().multiFactorAuth.listUserAuthFactors({ userId }),
  );
  const factor = factors.data.find(
    (item) => item.userId === userId && item.type === "totp",
  );
  if (!factor?.id) return yield* new AuthenticatorRequired();

  const challenge = yield* identityRequest(() =>
    workos().multiFactorAuth.challengeFactor({
      authenticationFactorId: factor.id,
    }),
  );
  if (!challenge.id || challenge.authenticationFactorId !== factor.id) {
    return yield* new InvalidCode();
  }
  const result = yield* identityRequest(() =>
    workos().multiFactorAuth.verifyChallenge({
      authenticationChallengeId: challenge.id,
      code,
    }),
  );
  if (
    result.valid !== true ||
    result.challenge.id !== challenge.id ||
    result.challenge.authenticationFactorId !== factor.id
  ) {
    return yield* new InvalidCode();
  }

  const now = yield* DateTime.now;
  const expiresAt = DateTime.toEpochMillis(
    DateTime.add(now, { seconds: verificationSeconds }),
  );
  return yield* identityRequest(async () =>
    sealData(
      { userId, sessionId: session.sessionId, expiresAt },
      {
        password: await cookiePassword("verification"),
        ttl: verificationSeconds,
      },
    ),
  );
});

export const hasVerification = Effect.fn("hasVerification")(
  function* (session: UserInfo) {
    const cookie = (yield* Effect.promise(() => cookies())).get(
      verificationCookie,
    );
    if (!cookie) return false;
    const data = yield* identityRequest(async () =>
      unsealData(cookie.value, {
        password: await cookiePassword("verification"),
      }),
    );
    const now = yield* DateTime.now;
    return (
      Schema.is(proof)(data) &&
      data.userId === session.user.id &&
      data.sessionId === session.sessionId &&
      data.expiresAt > DateTime.toEpochMillis(now)
    );
  },
  Effect.catch(() => Effect.succeed(false)),
);
