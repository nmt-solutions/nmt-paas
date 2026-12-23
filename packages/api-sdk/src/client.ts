import axios, { isAxiosError } from "axios";
import { nodePost, nodeRequest } from "./node-request.js";
import { APIResponse } from "./models/api-response";
import { ValidationErrors } from "./models/deployment-queue";

import {
  consumeRuntimeLogStream,
  type RuntimeLogEvent,
} from "./runtime-logs.js";

export class ControlPanelAPIClient {
  async queueDeployment(
    deploymentId: number,
    userId: string,
  ): Promise<APIResponse<true, ValidationErrors>> {
    try {
      const response = await axios.request<APIResponse<true, ValidationErrors>>(
        await nodePost("/deployments/queue", { deploymentId, userId }),
      );
      return response.data;
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined;
      return {
        status: "error",
        statusCode: status ?? 500,
        message: "Deployment handoff was not confirmed.",
        data: null,
        errors: { fieldErrors: {}, formErrors: [] },
      };
    }
  }

  async queuePublication(deploymentId: number, userId: string): Promise<void> {
    try {
      const response = await axios.request<APIResponse<true, ValidationErrors>>(
        await nodePost("/deployments/publication", { deploymentId, userId }),
      );
      if (response.data.status !== "success" || response.data.data !== true)
        throw new Error("Publication queue did not acknowledge recovery");
    } catch {
      // Transport exceptions may contain the grant header or request config.
      throw new Error(
        "Publication recovery was not acknowledged. Check its status before retrying.",
      );
    }
  }

  async streamRuntimeLogs(
    appId: number,
    deploymentId: number,
    onLog: (log: string) => void,
    signal?: AbortSignal,
    onEvent?: (event: RuntimeLogEvent) => void,
  ) {
    const request = await nodeRequest(
      `/logs/stream/${appId}/${deploymentId}`,
      undefined,
      signal,
    );
    const response = await fetch(request.url, {
      signal,
      headers: request.headers,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`Failed to stream deployment logs: ${response.status}`);
    }

    if (!response.body) {
      throw new Error("Deployment log stream is not available.");
    }

    await consumeRuntimeLogStream(response.body, (event) => {
      if (event.type === "runtime" && event.deploymentId !== deploymentId) {
        throw new Error("Host returned a different runtime identity.");
      }
      if (event.type === "log") onLog(event.text);
      if (onEvent) onEvent(event);
      else if (event.type === "error") throw new Error(event.message);
    });
  }

  async retireApp(appId: number, deploymentIds: number[]): Promise<boolean> {
    try {
      const response = await axios.request<APIResponse<{ complete: boolean }>>(
        await nodePost(`/apps/${appId}/retire`, { deploymentIds }),
      );
      return (
        response.data.status === "success" &&
        response.data.data?.complete === true
      );
    } catch {
      return false;
    }
  }
}
