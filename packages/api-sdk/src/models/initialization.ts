import * as Schema from "effect/Schema";
import { createHash } from "node:crypto";

const id = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(2147483647),
);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const ContainerId = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/),
);
export const ImageId = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
);

const Artifact = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["runtime", "builder"]),
    id: ContainerId,
    deploymentId: id,
  }),
  Schema.Struct({
    kind: Schema.Literal("image"),
    id: ImageId,
    deploymentId: id,
  }),
]);

export const TargetSelection = Schema.Struct({
  targetId: Schema.String.check(Schema.isUUID()),
});

export const HostScope = Schema.Struct({
  ...TargetSelection.fields,
  hostId: Schema.NonEmptyString,
  apps: Schema.Array(Schema.Struct({ id, deployments: Schema.Array(id) })),
  artifacts: Schema.Array(Artifact),
}).check(
  Schema.makeFilter(({ apps, artifacts }) => {
    const deployments = apps.flatMap((app) => app.deployments);
    const owned = new Set(deployments);
    return (
      new Set(apps.map((app) => app.id)).size === apps.length &&
      owned.size === deployments.length &&
      new Set(artifacts.map((artifact) => artifact.id)).size ===
        artifacts.length &&
      artifacts.every((artifact) => owned.has(artifact.deploymentId))
    );
  }),
);

export type HostScope = typeof HostScope.Type;
export type Artifact = typeof Artifact.Type;

// Pin the independently approved daemon inventory. Tuples keep the digest
// independent of object key order after a PostgreSQL jsonb round trip.
export function approvalLabel(scope: HostScope) {
  const inventory = [
    scope.hostId,
    scope.apps.map((app) => [app.id, app.deployments]),
    scope.artifacts.map((item) => [item.kind, item.id, item.deploymentId]),
  ];
  const digest = createHash("sha256")
    .update(JSON.stringify(inventory))
    .digest("hex");
  return `nmt.disposable-target.${scope.targetId}=${digest}`;
}

export const HostReport = Schema.Struct({
  ...TargetSelection.fields,
  hostId: Schema.NonEmptyString,
  remaining: Schema.Array(Schema.Union([ContainerId, ImageId])),
  retainedContainers: count,
  retainedVolumes: count,
});
export type HostReport = typeof HostReport.Type;
