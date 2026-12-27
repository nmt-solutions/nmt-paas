import "server-only";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { sealData, unsealData } from "iron-session";
import { cookies } from "next/headers";
import settings from "@/config/session.json";
import {
  ConsoleIdentity,
  cookiePassword,
  identityRequest,
} from "./console-session";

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

const challengeRecord = Schema.Struct({
  id: Schema.NonEmptyString,
  authenticationFactorId: Schema.NonEmptyString,
});

const verifiedChallenge = Schema.Struct({
  valid: Schema.Literal(true),
  challenge: challengeRecord,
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
  const identity = yield* ConsoleIdentity;
  const factor = yield* identity.authenticator(userId);
  if (!Schema.is(Schema.NonEmptyString)(factor?.id)) {
    return yield* new AuthenticatorRequired();
  }

  const challenge = yield* identity.challenge(factor.id);
  if (
    !Schema.is(challengeRecord)(challenge) ||
    challenge.authenticationFactorId !== factor.id
  ) {
    return yield* new InvalidCode();
  }
  const result = yield* identity.verify(challenge.id, code);
  if (
    !Schema.is(verifiedChallenge)(result) ||
    result.challenge.id !== challenge.id ||
    result.challenge.authenticationFactorId !== factor.id
  ) {
    return yield* new InvalidCode();
  }

  const now = yield* DateTime.now;
  const expiresAt = DateTime.toEpochMillis(
    DateTime.add(now, { seconds: verificationSeconds }),
  );
  const password = yield* cookiePassword("verification");
  return yield* identityRequest(() =>
    sealData(
      { userId, sessionId: session.sessionId, expiresAt },
      {
        password,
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
    if (!cookie) {
      return false;
    }
    const password = yield* cookiePassword("verification");
    const data = yield* identityRequest(() =>
      unsealData(cookie.value, {
        password,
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
