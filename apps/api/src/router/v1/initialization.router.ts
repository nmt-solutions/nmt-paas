import type Docker from "dockerode";
import { Router } from "express";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  approvalLabel,
  ContainerId,
  ImageId,
  HostScope,
  type Artifact,
  type HostReport,
} from "@repo/api-sdk/models/initialization";

class Unverified extends Schema.TaggedError<Unverified>()("Unverified", {}) {}
class TargetDocker extends Context.Service<TargetDocker, Docker>()(
  "api/TargetDocker",
) {}

const Daemon = Schema.Struct({
  ID: Schema.NonEmptyString,
  Labels: Schema.Array(Schema.String),
});
const Labels = Schema.Record(Schema.String, Schema.String);
const Inventory = Schema.Struct({
  containers: Schema.Array(
    Schema.Struct({
      Id: ContainerId,
      Names: Schema.Array(Schema.String),
      Labels: Schema.NullOr(Labels),
    }),
  ),
  images: Schema.Array(
    Schema.Struct({
      Id: ImageId,
      Labels: Schema.NullOr(Labels),
    }),
  ),
  volumes: Schema.Struct({
    Volumes: Schema.NullOr(
      Schema.Array(Schema.Struct({ Name: Schema.NonEmptyString })),
    ),
  }),
});
const Inspection = Schema.Struct({
  Id: Schema.NonEmptyString,
  Config: Schema.Struct({ Labels }),
  RepoTags: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
});

function request<A>(call: () => Promise<A>) {
  return Effect.tryPromise({ try: call, catch: () => new Unverified() });
}

const verifyDaemon = Effect.fn("verifyDaemon")(function* (scope: HostScope) {
  const docker = yield* TargetDocker;
  const info = yield* request(() => docker.info());
  const daemon = yield* Schema.decodeUnknownEffect(Daemon)(info);
  if (
    daemon.ID !== scope.hostId ||
    !daemon.Labels.includes(approvalLabel(scope))
  ) {
    return yield* new Unverified();
  }
});

function owns(
  scope: HostScope,
  artifact: Artifact,
  labels: Record<string, string>,
) {
  const app = scope.apps.find((item) =>
    item.deployments.includes(artifact.deploymentId),
  );
  if (
    !app ||
    labels["nmt.deployment-id"] !== String(artifact.deploymentId) ||
    labels["nmt.artifact"] !== artifact.kind
  ) {
    return false;
  }
  const appId = labels["nmt.app-id"];
  return (
    appId === String(app.id) ||
    (artifact.kind !== "runtime" && appId === undefined)
  );
}

function hasReplacement(scope: HostScope, inventory: typeof Inventory.Type) {
  const deployments = new Set(
    scope.apps.flatMap((app) => app.deployments.map(String)),
  );
  const apps = new Set(scope.apps.map((app) => String(app.id)));
  const approved = new Set(scope.artifacts.map((item) => item.id));

  const items: Array<
    (typeof inventory.containers)[number] | (typeof inventory.images)[number]
  > = [...inventory.containers, ...inventory.images];
  return items.some((item) => {
    if (approved.has(item.Id)) {
      return false;
    }
    // Names and partial labels can signal a collision, never grant ownership.
    if (
      deployments.has(item.Labels?.["nmt.deployment-id"] ?? "") ||
      apps.has(item.Labels?.["nmt.app-id"] ?? "")
    ) {
      return true;
    }
    return (
      "Names" in item &&
      item.Names.some((name) => {
        const match = /^\/(?:deployment|builder)-(\d+)$/.exec(name);
        return deployments.has(match?.[1] ?? "");
      })
    );
  });
}

const inventory = Effect.fn("inventory")(function* (scope: HostScope) {
  const docker = yield* TargetDocker;
  yield* verifyDaemon(scope);
  const current = yield* Schema.decodeUnknownEffect(Inventory)({
    containers: yield* request(() => docker.listContainers({ all: true })),
    images: yield* request(() => docker.listImages({ all: true })),
    volumes: yield* request(() => docker.listVolumes()),
  });
  if (hasReplacement(scope, current)) {
    return yield* new Unverified();
  }
  const { containers, images, volumes } = current;
  const remaining: string[] = [];
  let retainedContainers = containers.length;
  for (const artifact of scope.artifacts) {
    const items = artifact.kind === "image" ? images : containers;
    const item = items.find((entry) => entry.Id === artifact.id);
    if (!item) {
      continue;
    }
    if (!owns(scope, artifact, item.Labels ?? {})) {
      return yield* new Unverified();
    }
    remaining.push(item.Id);
    if (artifact.kind !== "image") {
      retainedContainers--;
    }
  }
  return {
    hostId: scope.hostId,
    targetId: scope.targetId,
    remaining,
    retainedContainers,
    retainedVolumes: volumes.Volumes?.length ?? 0,
  } satisfies HostReport;
});

const removeArtifact = Effect.fn("removeArtifact")(function* (
  scope: HostScope,
  artifact: Artifact,
) {
  const docker = yield* TargetDocker;
  yield* verifyDaemon(scope);
  const item: {
    inspect(): Promise<unknown>;
    remove(
      options: Docker.ContainerRemoveOptions | Docker.ImageRemoveOptions,
    ): Promise<unknown>;
  } =
    artifact.kind === "image"
      ? docker.getImage(artifact.id)
      : docker.getContainer(artifact.id);
  const current = yield* request(() => item.inspect());
  const inspected = yield* Schema.decodeUnknownEffect(Inspection)(current);
  if (
    inspected.Id !== artifact.id ||
    !owns(scope, artifact, inspected.Config.Labels)
  ) {
    return yield* new Unverified();
  }
  if (artifact.kind === "image") {
    // Shared references and parent layers must survive target initialization.
    const tag = new RegExp(
      `^ghcr\\.io/[^/]+/${artifact.deploymentId}:${artifact.deploymentId}$`,
    );
    if (inspected.RepoTags?.some((name) => !tag.test(name))) {
      return;
    }
    // Removal errors can be ambiguous. Only the fresh inventory can confirm
    // absence. An identity check failure above still halts the entire request.
    yield* request(() => item.remove({ force: false, noprune: true })).pipe(
      Effect.ignore,
    );
  } else {
    yield* request(() => item.remove({ force: true, v: false })).pipe(
      Effect.ignore,
    );
  }
});

const reconcile = Effect.fn("reconcile")(function* (
  input: unknown,
  remove: boolean,
) {
  const scope = yield* Schema.decodeUnknownEffect(HostScope)(input, {
    onExcessProperty: "error",
  });
  const before = yield* inventory(scope);
  if (!remove) {
    return before;
  }

  // Release containers first so image removal never needs force.
  const ordered = [...scope.artifacts].sort(
    (a, b) => Number(a.kind === "image") - Number(b.kind === "image"),
  );
  for (const artifact of ordered) {
    if (before.remaining.includes(artifact.id)) {
      yield* removeArtifact(scope, artifact);
    }
  }
  return yield* inventory(scope);
});

export function initializationRouter(docker: Docker) {
  const router = Router();
  const layer = Layer.succeed(TargetDocker, docker);
  for (const action of ["inspect", "remove"]) {
    router.post(`/${action}`, async (req, res) => {
      const result = await Effect.runPromise(
        reconcile(req.body, action === "remove").pipe(
          Effect.provide(layer),
          Effect.timeout("12 seconds"),
          Effect.catch(() => Effect.succeed(null)),
        ),
      );
      if (!result) {
        res
          .status(409)
          .json({ message: "Target cleanup could not be verified." });
        return;
      }
      res.json(result);
    });
  }
  return router;
}
