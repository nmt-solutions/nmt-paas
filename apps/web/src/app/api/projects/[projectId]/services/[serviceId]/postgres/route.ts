import { managementLimit } from "@/services/management-limit";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import {
  PostgresCommand,
  postgresAccess,
  consumerPassword,
} from "@/services/postgres";
import { SecretRoot, SecretTarget } from "@/services/scoped-secrets";
import { SecretCustody } from "@/services/secret-custody";

type Context =
  RouteContext<"/api/projects/[projectId]/services/[serviceId]/postgres">;

export async function POST(request: Request, context: Context) {
  const program = Effect.gen(function* () {
    const session = yield* Effect.tryPromise(consoleSession);
    if (!session || request.headers.has("authorization")) {
      return new Response(null, { status: 401 });
    }
    const refusal = yield* managementLimit(session.user.id);
    if (refusal) return refusal;
    const target = yield* Schema.decodeUnknownEffect(SecretTarget)(
      yield* Effect.promise(() => context.params),
    );
    const body = yield* Effect.tryPromise(() => request.json());
    const input = yield* Schema.decodeUnknownEffect(PostgresCommand)(body, {
      onExcessProperty: "error",
    });
    const scope = { ...target, ...input, ownerId: session.user.id };
    if (input.action === "password") return yield* consumerPassword(scope);
    return Response.json(yield* postgresAccess(scope, input), {
      headers: { "Cache-Control": "private, no-store" },
    });
  });
  const result = await Effect.runPromiseExit(
    program.pipe(
      Effect.scoped,
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretCustody.layer),
      Effect.catch((error) =>
        Effect.succeed(
          new Response(null, {
            status: error._tag === "SecretError" ? error.status : 400,
            headers: { "Cache-Control": "private, no-store" },
          }),
        ),
      ),
    ),
    { signal: request.signal },
  );

  if (Exit.isSuccess(result)) return result.value;
  if (request.signal.aborted && Cause.hasInterruptsOnly(result.cause)) {
    // The client left before confirmation. The command may already be saved.
    return new Response(null, {
      status: 499,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  throw Cause.squash(result.cause);
}
