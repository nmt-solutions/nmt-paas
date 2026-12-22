import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { HostReport, type HostScope } from "./models/initialization.js";
import env from "./env/vars.js";

export class HostUnconfirmed extends Schema.TaggedError<HostUnconfirmed>()(
  "HostUnconfirmed",
  {},
) {}

// A retry always uses the durable scope. Never follow a redirect with a host key.
export const verifyTarget = Effect.fn("verifyTarget")(function* (
  action: "inspect" | "remove",
  scope: HostScope,
) {
  const client = yield* HttpClient.HttpClient;
  const url = `${env.variables.API_BASE_URL}/initialization/${action}`;
  const request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.bearerToken(env.variables.API_KEY),
    HttpClientRequest.bodyJsonUnsafe(scope),
  );
  const result = yield* client.execute(request).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(HostReport)),
    Effect.provideService(FetchHttpClient.RequestInit, {
      redirect: "error",
      cache: "no-store",
    }),
    Effect.timeout("15 seconds"),
    Effect.mapError(() => new HostUnconfirmed()),
  );
  if (result.targetId !== scope.targetId || result.hostId !== scope.hostId) {
    return yield* new HostUnconfirmed();
  }
  return result;
}, Effect.provide(FetchHttpClient.layer));
