import * as Schema from "effect/Schema";
import { ContainerId, TargetSelection } from "./initialization.js";

const operationId = Schema.String.check(Schema.isUUID());
const resourceId = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(2147483647),
);
const runtime = { ...TargetSelection.fields, runtimeId: ContainerId };
export const RuntimeSelection = Schema.Struct({
  ...runtime,
  previous: Schema.NullOr(operationId),
  action: Schema.Literals(["inspect", "stop", "start"]),
});
export type RuntimeSelection = typeof RuntimeSelection.Type;

export const NodeOperation = Schema.Struct({
  ...runtime,
  operationId,
  hostId: Schema.NonEmptyString,
  ownerId: Schema.NonEmptyString,
  appId: resourceId,
  deploymentId: resourceId,
  action: RuntimeSelection.fields.action,
});
export type NodeOperation = typeof NodeOperation.Type;

export const NodeResult = Schema.Struct({
  ...NodeOperation.fields,
  state: Schema.Literals(["running", "stopped", "denied"]),
});

export const NodeCapabilities = Schema.Struct({
  version: Schema.Literal(1),
  operations: Schema.Tuple([
    Schema.Literal("inspect"),
    Schema.Literal("start"),
    Schema.Literal("stop"),
    Schema.Literal("logs"),
    Schema.Literal("maintenance"),
  ]),
  publicWorkloads: Schema.Literal(false),
});
