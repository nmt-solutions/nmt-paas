import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import {
  ArtifactCommand,
  ArtifactError,
  ArtifactTarget,
  manageArtifacts,
  transferArtifact,
} from "@/services/artifacts";
import { boundedBody } from "@/services/artifact-objects";
import { ArtifactStore, artifactsEnabled } from "@/services/artifact-store";

type Context =
  RouteContext<"/api/projects/[projectId]/services/[serviceId]/artifacts">;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const deny = (status: number) => new Response(null, { status, headers });
const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ArtifactCommand),
);

async function handle(request: Request, context: Context) {
  if (!artifactsEnabled) return deny(503);
  if (new URL(request.url).search || request.headers.has("range"))
    return deny(400);
  const params = await context.params;
  const program = Effect.gen(function* () {
    const session = yield* Effect.tryPromise({
      try: consoleSession,
      catch: () => new ArtifactError({ status: 503 }),
    });
    if (!session) return deny(401);
    const refusal = yield* managementLimit(session.user.id);
    if (refusal) return refusal;
    const target = {
      ...(yield* Schema.decodeUnknownEffect(ArtifactTarget)(params)),
      ownerId: session.user.id,
    };
    if (request.method === "POST") {
      if (request.headers.has("authorization")) return deny(403);
      const body = yield* Effect.tryPromise({
        try: () =>
          boundedBody(
            request.body,
            4096,
            AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
          ),
        catch: () => new ArtifactError({ status: 400 }),
      });
      const command = yield* decode(body.toString("utf8"), {
        onExcessProperty: "error",
      });
      const result = yield* manageArtifacts(target, command);
      return Response.json(result, { headers });
    }
    if (request.method !== "GET" && request.method !== "PUT") return deny(405);
    const data = yield* transferArtifact(target, request).pipe(
      Effect.provide(ArtifactStore.layer),
    );
    if (!data) return deny(204);
    return new Response(data.body, {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Length": String(data.length),
      },
    });
  });
  return Effect.runPromise(
    program.pipe(
      Effect.catch((error) =>
        Effect.succeed(
          deny(
            error._tag === "ArtifactError"
              ? error.status
              : error._tag === "SchemaError"
                ? 400
                : 503,
          ),
        ),
      ),
    ),
  );
}
export const GET = handle;
export const PUT = handle;
export const POST = handle;
