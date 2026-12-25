import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import { SecretCustody, SecretError } from "@/services/secret-custody";
import {
  listSecrets,
  manageSecret,
  SecretChecks,
  SecretCommand,
  SecretRoot,
  SecretTarget,
} from "@/services/scoped-secrets";

type Context =
  RouteContext<"/api/projects/[projectId]/services/[serviceId]/secrets">;
const headers = { "Cache-Control": "private, no-store" };
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SecretCommand));

async function handle(request: Request, context: Context) {
  const params = await context.params;
  const program = Effect.gen(function* () {
    const session = yield* Effect.tryPromise({
      try: consoleSession,
      catch: () => new SecretError({ status: 503 }),
    });
    if (!session || request.headers.has("authorization")) {
      return new Response(null, { status: 401, headers });
    }
    const refusal = yield* managementLimit(session.user.id);
    if (refusal) return refusal;
    const target = yield* Schema.decodeUnknownEffect(SecretTarget)(params);
    const owner = session.user.id;
    if (request.method !== "POST") {
      const result = yield* listSecrets(target, owner).pipe(
        Effect.provide(SecretCustody.layer),
      );
      return Response.json(result, { headers });
    }

    // A schema error may contain the rejected input. Never propagate it.
    const command = yield* Effect.tryPromise({
      try: async () =>
        decode(await request.text(), { onExcessProperty: "error" }),
      catch: () => new SecretError({ status: 400 }),
    });
    if (Option.isNone(command)) return yield* new SecretError({ status: 400 });
    yield* manageSecret(target, owner, command.value).pipe(
      Effect.provide(SecretCustody.layer),
    );
    return new Response(null, { status: 204, headers });
  });

  return Effect.runPromise(
    program.pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretChecks.layer),
      Effect.catch((error) =>
        Effect.succeed(
          new Response(null, {
            status: error._tag === "SecretError" ? error.status : 400,
            headers,
          }),
        ),
      ),
    ),
    { signal: request.signal },
  );
}

export const GET = handle;
export const POST = handle;
