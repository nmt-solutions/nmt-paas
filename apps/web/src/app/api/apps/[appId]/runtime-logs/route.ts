import { managementLimit } from "@/services/management-limit";
import "server-only";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  checkSession,
  ConsoleIdentity,
  readConsoleSession,
} from "@/services/console-session";
import { encodeRuntimeLogEvent } from "@repo/api-sdk/runtime-logs";
import {
  DeploymentReads,
  InspectionNotFound,
  latestRuntime,
} from "@/services/deployment-inspection";
import {
  RuntimeLogProvider,
  runtimeLogStream,
} from "@/services/runtime-log-stream";

export const dynamic = "force-dynamic";

const encoder = new TextEncoder();
const appIdSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
);
const dependencies = Layer.merge(
  DeploymentReads.layer,
  RuntimeLogProvider.layer,
);

export async function GET(
  request: Request,
  { params }: RouteContext<"/api/apps/[appId]/runtime-logs">,
) {
  const { appId } = await params;
  const response = Effect.gen(function* () {
    const session = yield* readConsoleSession.pipe(
      Effect.provide(ConsoleIdentity.layer),
    );
    if (!session) return new Response("Log in again.", { status: 401 });
    const refusal = yield* managementLimit(session.user.id);
    if (refusal?.status === 503)
      return new Response("Runtime logs unavailable", { status: 503 });
    if (refusal) return refusal;
    const { user } = session;

    const id = yield* Schema.decodeUnknownEffect(appIdSchema)(appId);
    const deployment = yield* latestRuntime(id, user.id);
    if (!deployment) {
      return yield* new InspectionNotFound({ resource: "Deployment" });
    }

    const events = yield* runtimeLogStream(
      {
        appId: id,
        deploymentId: deployment.id,
        userId: user.id,
      },
      checkSession(session),
    );
    const stream = events.pipe(
      Stream.map((event) => encoder.encode(encodeRuntimeLogEvent(event))),
      Stream.toReadableStreamWith(Context.empty(), { signal: request.signal }),
    );
    return new Response(stream, {
      headers: {
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream",
        "X-Accel-Buffering": "no",
      },
    });
  });

  const result = await Effect.runPromiseExit(
    response.pipe(
      Effect.provide(dependencies),
      Effect.catchTags({
        SchemaError: () =>
          Effect.succeed(
            new Response("Invalid application ID", { status: 400 }),
          ),
        InspectionNotFound: () =>
          Effect.succeed(new Response("Deployment not found", { status: 404 })),
        InspectionUnavailable: () =>
          Effect.succeed(
            new Response("Runtime logs unavailable", { status: 503 }),
          ),
      }),
    ),
    { signal: request.signal },
  );

  if (Exit.isSuccess(result)) return result.value;
  if (request.signal.aborted && Cause.hasInterruptsOnly(result.cause)) {
    return new Response(null, { status: 204 });
  }
  throw Cause.squash(result.cause);
}
