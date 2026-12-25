import { Router } from "express";
import type Docker from "dockerode";
import { RuntimeHost } from "../../docker/runtime.js";
import { runHostRequest } from "../../models/host-request.js";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NodeOperation } from "@repo/api-sdk/models/node-operation";

const Daemon = Schema.Struct({
  ID: Schema.NonEmptyString,
  Labels: Schema.Array(Schema.String),
});
const Empty = Schema.Array(Schema.Unknown).check(Schema.isMaxLength(0));
const Runtime = Schema.Struct({
  Id: Schema.NonEmptyString,
  Config: Schema.Struct({
    Labels: Schema.Record(Schema.String, Schema.String),
  }),
  State: Schema.Struct({ Running: Schema.Boolean, Status: Schema.String }),
  Mounts: Empty,
  HostConfig: Schema.Struct({
    Privileged: Schema.Literal(false),
    Runtime: Schema.Literal("io.containerd.kata.v2"),
    NetworkMode: Schema.Literal("none"),
    Devices: Schema.NullOr(Empty),
    DeviceRequests: Schema.NullOr(Empty),
  }),
});

// The local daemon must already approve the immutable test container.
// There is no create, pull, exec, update or caller-selected runtime path.
const inspect = Effect.fn("inspectTestRuntime")(function* (
  command: NodeOperation,
) {
  const host = yield* RuntimeHost;
  const daemon = yield* Schema.decodeUnknownEffect(Daemon)(yield* host.info());
  if (
    daemon.ID !== command.hostId ||
    !daemon.Labels.includes(
      `nmt.test-runtime.${command.targetId}=${command.runtimeId}`,
    )
  )
    return "denied" as const;
  const details = yield* Schema.decodeUnknownEffect(Runtime)(
    yield* host.inspect(command.runtimeId),
  );
  const labels = details.Config.Labels;
  if (
    details.Id !== command.runtimeId ||
    labels["nmt.owner-id"] !== command.ownerId ||
    labels["nmt.app-id"] !== String(command.appId) ||
    labels["nmt.deployment-id"] !== String(command.deploymentId) ||
    labels["nmt.artifact"] !== "runtime"
  )
    return "denied" as const;
  if (details.State.Status === "running" && details.State.Running)
    return "running" as const;
  if (
    ["exited", "created"].includes(details.State.Status) &&
    !details.State.Running
  )
    return "stopped" as const;
  return "unknown" as const;
});

const operate = Effect.fn("operateTestRuntime")(
  function* (command: NodeOperation) {
    const before = yield* inspect(command);
    if (
      command.action === "inspect" ||
      before === "denied" ||
      before === "unknown"
    )
      return before;
    const host = yield* RuntimeHost;
    const desired = command.action === "start" ? "running" : "stopped";
    if (before === desired) return before;
    yield* host[command.action](command.runtimeId);
    const after = yield* inspect(command);
    return after === desired ? after : ("unknown" as const);
  },
  Effect.timeout("12 seconds"),
  Effect.catch(() => Effect.succeed("unknown" as const)),
);

export function nodeRouter(docker: Docker) {
  const router = Router();
  router.get("/capabilities", (_req, res) => {
    res.json({
      version: 1,
      operations: ["inspect", "start", "stop", "logs", "maintenance"],
      publicWorkloads: false,
    });
  });
  router.post("/operations", async (req, res) => {
    const command = Schema.decodeUnknownOption(NodeOperation)(req.body, {
      onExcessProperty: "error",
    });
    if (command._tag === "None") {
      res.sendStatus(400);
      return;
    }
    const state = await runHostRequest(
      res,
      operate(command.value).pipe(Effect.provide(RuntimeHost.layer(docker))),
    );
    if (state === undefined) return;
    if (state === "unknown") {
      res.sendStatus(503);
      return;
    }
    res.json({ ...command.value, state });
  });
  return router;
}
