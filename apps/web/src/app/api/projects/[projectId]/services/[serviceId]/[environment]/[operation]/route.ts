import * as Effect from "effect/Effect";
import { rateResponse } from "@/services/management-limit";
import {
  ClientCredentials,
  clientStatus,
} from "@/services/service-credentials";

const headers = { "Cache-Control": "private, no-store" };

function denied() {
  return new Response(null, { status: 403, headers });
}

export async function GET(
  request: Request,
  context: RouteContext<"/api/projects/[projectId]/services/[serviceId]/[environment]/[operation]">,
) {
  if (request.method !== "GET" || new URL(request.url).search) {
    return denied();
  }
  const params = await context.params;
  const authorization = request.headers.get("authorization");
  return Effect.runPromise(
    clientStatus(params, authorization).pipe(
      Effect.provide(ClientCredentials.layer),
      Effect.match({
        onSuccess: (result) =>
          result ? Response.json(result, { headers }) : denied(),
        onFailure: (error) =>
          error._tag === "ManagementLimited"
            ? rateResponse(error.seconds)
            : error._tag === "SchemaError"
              ? denied()
              : new Response(null, { status: 503, headers }),
      }),
    ),
    { signal: request.signal },
  );
}
