import "server-only";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import {
  ControlPanelAPIClient,
  deploymentCommands,
} from "@repo/api-sdk/client";

export { HandoffUnavailable } from "@repo/api-sdk/client";
export default new ControlPanelAPIClient();

export class DeploymentHost extends Context.Service<
  DeploymentHost,
  typeof deploymentCommands
>()("web/services/DeploymentHost") {
  static readonly layer = Layer.succeed(DeploymentHost, deploymentCommands);
}
