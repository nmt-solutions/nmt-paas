import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import { joinedRequest } from "./joined-request.js";
import axios, { isAxiosError } from "axios";
import * as Schema from "effect/Schema";
import { nodePost, nodeRequest } from "./node-request.js";
import { APIResponse } from "./models/api-response";
import { ValidationErrors } from "./models/deployment-queue";

import {
  consumeRuntimeLogStream,
  type RuntimeLogEvent,
} from "./runtime-logs.js";

// Older peers omit the numeric status. A contradictory reply never confirms
// a handoff, even when the outer HTTP request succeeded.
const acknowledged = Schema.is(
  Schema.Struct({
    status: Schema.Literal("success"),
    statusCode: Schema.optional(Schema.Literals([200, 201])),
    data: Schema.Literal(true),
  }),
);
const retired = Schema.is(
  Schema.Struct({
    status: Schema.Literal("success"),
    statusCode: Schema.optional(Schema.Literal(200)),
    data: Schema.Struct({ complete: Schema.Literal(true) }),
  }),
);

export class HandoffUnavailable extends Data.TaggedError("HandoffUnavailable")<{
  status?: number;
}> {}

type Receipt = APIResponse<true, ValidationErrors>;

function unavailable(cause: unknown) {
  const status = isAxiosError(cause) ? cause.response?.status : undefined;
  return new HandoffUnavailable({ status });
}

// The one-use challenge and the command share one deadline. An interrupted
// command must settle before the enclosing app lock can be released.
function command<A>(request: (signal: AbortSignal) => Promise<A>) {
  return joinedRequest({ try: request, catch: unavailable }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(new HandoffUnavailable({})),
    }),
  );
}

function enqueue(path: string, deploymentId: number, userId: string) {
  return command(async (signal) => {
    const options = await nodePost(path, { deploymentId, userId }, signal);
    const response = await axios.request<Receipt>(options);
    if (![200, 201].includes(response.status) || !acknowledged(response.data)) {
      throw new Error("Unconfirmed deployment");
    }
    return response.data;
  });
}

function rejected(error: HandoffUnavailable): Receipt {
  return {
    status: "error",
    statusCode: error.status ?? 500,
    message: "Deployment handoff was not confirmed.",
    data: null,
    errors: { fieldErrors: {}, formErrors: [] },
  };
}

export const deploymentCommands = {
  deploy: (deploymentId: number, userId: string) =>
    enqueue("/deployments/queue", deploymentId, userId).pipe(
      Effect.catch((error) =>
        error.status === undefined
          ? Effect.fail(error)
          : Effect.succeed(rejected(error)),
      ),
    ),
  publish: (deploymentId: number, userId: string) =>
    enqueue("/deployments/publication", deploymentId, userId).pipe(
      Effect.asVoid,
    ),
  retire: (appId: number, deploymentIds: number[]) =>
    command(async (signal) => {
      const options = await nodePost(
        `/apps/${appId}/retire`,
        { deploymentIds },
        signal,
      );
      const response = await axios.request<unknown>(options);
      return response.status === 200 && retired(response.data);
    }),
};

export function subscribeRuntimeLogs(
  appId: number,
  deploymentId: number,
  onLog: (log: string) => void,
  onEvent?: (event: RuntimeLogEvent) => void,
) {
  return joinedRequest({
    try: (signal) => stream(appId, deploymentId, onLog, signal, onEvent),
    catch: (error) =>
      error instanceof Error
        ? error
        : new Error("Runtime log connection unavailable"),
  });
}

async function stream(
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
    await response.body?.cancel().catch(() => undefined);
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

// Existing JavaScript callers retain Promise results and refusal vocabulary.
export class ControlPanelAPIClient {
  async queueDeployment(
    deploymentId: number,
    userId: string,
    signal?: AbortSignal,
  ): Promise<Receipt> {
    try {
      return await Effect.runPromise(
        deploymentCommands.deploy(deploymentId, userId),
        { signal },
      );
    } catch {
      return rejected(new HandoffUnavailable({}));
    }
  }

  async queuePublication(
    deploymentId: number,
    userId: string,
    signal?: AbortSignal,
  ) {
    try {
      await Effect.runPromise(
        deploymentCommands.publish(deploymentId, userId),
        { signal },
      );
    } catch {
      throw new Error(
        "Publication recovery was not acknowledged. Check its status before retrying.",
      );
    }
  }

  streamRuntimeLogs(
    appId: number,
    deploymentId: number,
    onLog: (log: string) => void,
    signal?: AbortSignal,
    onEvent?: (event: RuntimeLogEvent) => void,
  ) {
    return Effect.runPromise(
      subscribeRuntimeLogs(appId, deploymentId, onLog, onEvent),
      { signal },
    );
  }

  async retireApp(
    appId: number,
    deploymentIds: number[],
    signal?: AbortSignal,
  ) {
    try {
      return await Effect.runPromise(
        deploymentCommands.retire(appId, deploymentIds),
        { signal },
      );
    } catch {
      return false;
    }
  }
}
