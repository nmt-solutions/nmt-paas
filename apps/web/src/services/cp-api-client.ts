import "server-only";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ControlPanelAPIClient } from "@repo/api-sdk/client";

const cpApiClient = new ControlPanelAPIClient();
export default cpApiClient;

export class HandoffUnavailable extends Data.TaggedError(
  "HandoffUnavailable",
) {}

// The request owns both the one-use challenge and the following signed POST.
// Cancellation waits for the adapter before releasing any lifecycle lock.
function send<A>(request: (signal: AbortSignal) => Promise<A>) {
  return joinedRequest({
    try: request,
    catch: () => new HandoffUnavailable(),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(new HandoffUnavailable()),
    }),
  );
}

const commands = {
  retire: (appId: number, deploymentIds: number[]) =>
    send((signal) => cpApiClient.retireApp(appId, deploymentIds, signal)),
  publish: (deploymentId: number, ownerId: string) =>
    send((signal) =>
      cpApiClient.queuePublication(deploymentId, ownerId, signal),
    ),
  deploy: (deploymentId: number, ownerId: string) =>
    send((signal) =>
      cpApiClient.queueDeployment(deploymentId, ownerId, signal),
    ),
};

export class DeploymentHost extends Context.Service<
  DeploymentHost,
  typeof commands
>()("web/services/DeploymentHost") {
  static readonly layer = Layer.succeed(DeploymentHost, commands);
}
