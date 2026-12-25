import "server-only";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DeploymentHost } from "./cp-api-client";
import { DeploymentReads, InspectionNotFound } from "./deployment-inspection";

export const PublicationSelection = Schema.Struct({
  deploymentId: Schema.Int.check(Schema.isGreaterThan(0)),
});

export class VerificationNeeded extends Data.TaggedError(
  "VerificationNeeded",
) {}
export class ImageUnavailable extends Data.TaggedError("ImageUnavailable") {}

type Access = "owner" | "administrator" | "verification-needed";

const requirePublication = Effect.fn("requirePublication")(function* (
  deploymentId: number,
  userId: string,
  access: Access,
) {
  const store = yield* DeploymentReads;
  const record = yield* store.publication(
    deploymentId,
    userId,
    access === "administrator",
  );
  if (!record && access === "verification-needed")
    return yield* new VerificationNeeded();
  if (!record) return yield* new InspectionNotFound({ resource: "Deployment" });
  return record;
});

export const publication = Effect.fn("publication")(function* (
  deploymentId: number,
  userId: string,
  administrator: boolean,
) {
  const record = yield* requirePublication(
    deploymentId,
    userId,
    administrator ? "administrator" : "owner",
  );
  return {
    deploymentId: record.deploymentId,
    status: record.status,
    publication: record.publication,
  };
});

export const retryPublication = Effect.fn("retryPublication")(function* (
  deploymentId: number,
  userId: string,
  access: Access,
) {
  const record = yield* requirePublication(deploymentId, userId, access);
  if (!record.publication || record.status !== "success")
    return yield* new ImageUnavailable();
  if (record.publication.status === "published")
    return { deploymentId, queued: false };

  // A verified administrator still queues only the saved owner's image.
  const host = yield* DeploymentHost;
  yield* host.publish(deploymentId, record.userId);
  return { deploymentId, queued: true };
});

export const dispatches = Effect.fn("dispatches")(function* (
  appId: number,
  owner: string,
) {
  const store = yield* DeploymentReads;
  if (!(yield* store.app(appId, owner)))
    return yield* new InspectionNotFound({ resource: "App" });
  return yield* store.dispatches(appId, owner);
});
