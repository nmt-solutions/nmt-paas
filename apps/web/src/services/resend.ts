import "server-only";
import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import settings from "../config/email.json";

export const mailbox = Schema.String.check(
  Schema.isMaxLength(254),
  Schema.isPattern(
    /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/,
  ),
);
const reviewedScope = Schema.Struct({
  enabled: Schema.Boolean,
  p17Passed: Schema.Literal(true),
  signedWebhooks: Schema.Literal(true),
  sender: mailbox,
  verifiedDomain: Schema.String.check(
    Schema.isPattern(/^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/),
  ),
  keyDomain: Schema.String,
  permission: Schema.Literal("sending_access"),
  keyFingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

export function signingSecret(env: NodeJS.ProcessEnv = process.env) {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret || !/^whsec_[A-Za-z0-9+/]{24,}={0,2}$/.test(secret)) return;
  return Buffer.from(secret.slice(6), "base64");
}

// The sending-only credential cannot inspect account permissions. Bind it
// to the exact domain and key verified during operator review.
export function receiptScope() {
  const config: unknown = settings;
  if (!Schema.is(reviewedScope)(config)) return;
  if (
    config.keyDomain !== config.verifiedDomain ||
    !config.sender.endsWith("@" + config.verifiedDomain)
  )
    return;
  return config;
}

// Pausing outbound mail must not discard signed results for earlier sends.
export function emailScope() {
  const scope = receiptScope();
  return scope?.enabled ? scope : undefined;
}

export const sendEmail = Effect.fn("sendEmail")(
  function* (key: string, id: string, body: string) {
    const response = yield* HttpClientRequest.post(
      "https://api.resend.com/emails",
    ).pipe(
      HttpClientRequest.bearerToken(key),
      HttpClientRequest.setHeader("Idempotency-Key", "notice/" + id),
      HttpClientRequest.bodyText(body, "application/json"),
      (request) =>
        HttpClient.HttpClient.pipe(
          Effect.flatMap((client) =>
            HttpClient.withScope(client).execute(request),
          ),
        ),
    );
    if ([400, 401, 403, 422].includes(response.status))
      return { status: "failed" } as const;
    yield* HttpClientResponse.filterStatusOk(response);
    const receipt = yield* HttpClientResponse.schemaBodyJson(
      Schema.Struct({ id: Schema.String.check(Schema.isUUID()) }),
    )(response);
    return { status: "accepted", providerId: receipt.id } as const;
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, {
    redirect: "error",
    cache: "no-store",
  }),
  Effect.scoped,
  Effect.timeout("5 seconds"),
  Effect.catch(() => Effect.succeed({ status: "unknown" } as const)),
);
