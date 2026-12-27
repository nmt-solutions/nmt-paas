import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import {
  ClientCredentials,
  Command,
  CredentialUnavailable,
  manageCredential,
  Service,
} from "@/services/service-credentials";

type Context =
  RouteContext<"/api/projects/[projectId]/services/[serviceId]/credential">;

const headers = { "Cache-Control": "private, no-store" };
const decodeCommand = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Command),
);

async function handle(request: Request, context: Context) {
  const params = await context.params;
  const program = Effect.gen(function* () {
    const session = yield* Effect.tryPromise({
      try: consoleSession,
      catch: () => new CredentialUnavailable(),
    });
    if (!session || request.headers.has("authorization")) {
      return { status: 401 } as const;
    }

    const refusal = yield* managementLimit(session.user.id);
    if (refusal) return refusal;
    const service = yield* Schema.decodeUnknownEffect(Service)(params);
    if (request.method !== "POST") {
      return yield* manageCredential(service, session.user.id, {
        action: "read",
      });
    }

    const input = yield* Effect.tryPromise({
      try: () => request.text(),
      catch: () => new CredentialUnavailable(),
    });
    const command = yield* decodeCommand(input, { onExcessProperty: "error" });
    return yield* manageCredential(service, session.user.id, command);
  });

  return Effect.runPromise(
    program.pipe(
      Effect.provide(ClientCredentials.layer),
      Effect.match({
        onSuccess: (response) => {
          if (response instanceof Response) return response;
          const { status, ...result } = response;
          return Response.json(result, { status, headers });
        },
        onFailure: (error) =>
          new Response(null, {
            status: error._tag === "SchemaError" ? 400 : 503,
            headers,
          }),
      }),
    ),
    { signal: request.signal },
  );
}

export const GET = handle;
export const POST = handle;
