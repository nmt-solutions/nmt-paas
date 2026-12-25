import { Router } from "express";
import type Docker from "dockerode";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { docker } from "../../docker/docker.js";
import { RuntimeHost } from "../../docker/runtime.js";
import { runHostRequest } from "../../models/host-request.js";

const AppId = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 2147483647 }),
);
const Retirement = Schema.Struct({
  deploymentIds: Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))),
});

function owns(
  appId: number,
  allowed: Set<string>,
  labels: Record<string, string>,
  names: string[],
) {
  const deployment = labels?.["nmt.deployment-id"];
  if (
    !deployment ||
    !allowed.has(deployment) ||
    labels["nmt.app-id"] !== String(appId)
  ) {
    return false;
  }
  return (
    labels["nmt.artifact"] === "runtime" ||
    (!("nmt.artifact" in labels) && names.includes(`/deployment-${deployment}`))
  );
}

const removeRuntime = Effect.fn("removeRuntime")(
  function* (appId: number, allowed: Set<string>, item: Docker.ContainerInfo) {
    if (!item.Id || !owns(appId, allowed, item.Labels, item.Names))
      return false;
    const host = yield* RuntimeHost;
    const current = yield* host.inspect(item.Id);
    if (
      current.Id !== item.Id ||
      !owns(appId, allowed, current.Config.Labels, [current.Name]) ||
      current.Config.Labels["nmt.deployment-id"] !==
        item.Labels["nmt.deployment-id"]
    ) {
      return false;
    }
    yield* host.remove(item.Id);
    return true;
  },
  Effect.catchTag("RuntimeUnavailable", (error) =>
    Effect.succeed(error.missing),
  ),
);

const cleanup = Effect.fn("retireAppRuntimes")(function* (
  appId: number,
  deploymentIds: readonly number[],
) {
  const host = yield* RuntimeHost;
  const allowed = new Set(deploymentIds.map(String));
  let complete = true;
  for (const item of yield* host.list()) {
    const labels = item.Labels ?? {};
    const candidate =
      (labels["nmt.app-id"] === String(appId) &&
        (labels["nmt.artifact"] === "runtime" ||
          (!("nmt.artifact" in labels) &&
            allowed.has(labels["nmt.deployment-id"] ?? "")))) ||
      item.Names.some(
        (name) =>
          name.startsWith("/deployment-") &&
          allowed.has(name.slice("/deployment-".length)),
      );
    if (!candidate) continue;
    // Reinspect each immutable ID. A failed sibling keeps the outcome pending
    // but must not prevent cleanup of another verified runtime.
    if (!(yield* removeRuntime(appId, allowed, item))) complete = false;
  }
  return complete;
});

// Owner authorization and durable retirement happen in the web application.
// This signed host action accepts app/deployment identities only.
export function retirementRouter(client: Docker) {
  const router = Router();
  router.post("/:appId/retire", async (req, res) => {
    const appId = Schema.decodeUnknownOption(AppId)(req.params.appId);
    const input = Schema.decodeUnknownOption(Retirement)(req.body, {
      onExcessProperty: "error",
    });
    if (appId._tag === "None" || input._tag === "None") {
      res.status(400).json({
        status: "error",
        message: "Invalid app retirement",
        data: null,
      });
      return;
    }

    const complete = await runHostRequest(
      res,
      cleanup(appId.value, input.value.deploymentIds).pipe(
        Effect.provide(RuntimeHost.layer(client)),
        Effect.timeout("12 seconds"),
        Effect.catch(() => Effect.succeed(null)),
      ),
    );
    if (complete === undefined) return;
    if (complete === null) {
      res.status(503).json({
        status: "error",
        statusCode: 503,
        message: "Runtime cleanup unavailable",
        data: null,
        errors: null,
      });
      return;
    }
    res.json({
      status: "success",
      statusCode: 200,
      message: "App retired; runtime cleanup outcome",
      data: { complete },
      errors: null,
    });
  });
  return router;
}

export default retirementRouter(docker);
