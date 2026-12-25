import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { HostReport, type HostScope } from "./models/initialization.js";
import { joinedRequest } from "./joined-request.js";
import { nodeRequest } from "./node-request.js";

export class HostUnconfirmed extends Schema.TaggedError<HostUnconfirmed>()(
  "HostUnconfirmed",
  {},
) {}

// A retry always uses the durable scope. Never follow a redirect with a signed request.
export const verifyTarget = Effect.fn("verifyTarget")(function* (
  action: "inspect" | "remove",
  scope: HostScope,
) {
  const client = yield* HttpClient.HttpClient;
  const grant = yield* joinedRequest({
    try: (signal) => nodeRequest(`/initialization/${action}`, scope, signal),
    catch: () => new HostUnconfirmed(),
  });
  const request = HttpClientRequest.post(grant.url).pipe(
    HttpClientRequest.setHeaders(grant.headers),
    HttpClientRequest.bodyJsonUnsafe(scope),
  );
  const result = yield* HttpClient.withScope(client)
    .execute(request)
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(HostReport)),
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "error",
        cache: "no-store",
      }),
      Effect.scoped,
      Effect.timeout("12 seconds"),
      Effect.mapError(() => new HostUnconfirmed()),
    );
  if (result.targetId !== scope.targetId || result.hostId !== scope.hostId) {
    return yield* new HostUnconfirmed();
  }
  return result;
}, Effect.provide(FetchHttpClient.layer));
