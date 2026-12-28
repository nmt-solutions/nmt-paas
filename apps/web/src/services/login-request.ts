import "server-only";
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NextResponse } from "next/server";
import settings from "@/config/session.json";
import { cookieOptions } from "@/config/session-cookies";
import { ConsoleIdentity } from "./console-session";
import { requestBytes } from "./request-body";

const account = Schema.Struct({
  email: Schema.Tuple([
    Schema.String.check(
      Schema.isMaxLength(254),
      Schema.isPattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/),
    ),
  ]),
  method: Schema.Tuple([Schema.Literals(["email", "google"])]),
});
export type AccountChoice = { email: string; method: "email" | "google" };

const parseChoice = Effect.fn("parseChoice")(function* (request: Request) {
  const bytes = yield* requestBytes(request, 2048);
  const form = new URLSearchParams(bytes.toString("utf8"));
  const fields = yield* Schema.decodeUnknownEffect(account)({
    email: form.getAll("email").map((value) => value.trim().toLowerCase()),
    method: form.getAll("method"),
  });
  return { email: fields.email[0], method: fields.method[0] };
});

export function readChoice(request: Request) {
  return Effect.option(parseChoice(request));
}

export function emailDigest(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export const beginLogin = Effect.fn("beginLogin")(function* (
  choice?: AccountChoice,
) {
  const identity = yield* ConsoleIdentity;
  const { url, state, codeVerifier } = yield* identity.login(choice);
  const destination = new URL(url);
  if (choice?.method === "email") {
    // This SDK version has no maxAge option. Ask AuthKit to authenticate again.
    destination.searchParams.set("max_age", "0");
  }
  // Keep the expected account with this specific verifier. Two tabs can start
  // separate logins without changing which email the other callback accepts.
  const binding = choice
    ? codeVerifier + ":" + emailDigest(choice.email)
    : codeVerifier;
  const response = NextResponse.redirect(destination, choice ? 303 : 307);
  response.cookies.set(`__Host-nmt-login-${state}`, binding, {
    ...cookieOptions,
    maxAge: settings.loginSeconds,
  });
  return response;
});
