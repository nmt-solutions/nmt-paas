import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import axios from "axios";
import { isDeepStrictEqual } from "node:util";
import {
  NodeCapabilities,
  NodeOperation,
  NodeResult,
} from "./models/node-operation.js";
import { nodePost, nodeRequest } from "./node-request.js";

// No transport failure or unrelated receipt establishes runtime state.
export const operateRuntime = Effect.fn("operateRuntime")(
  function* (input: NodeOperation) {
    const command = yield* Schema.decodeUnknownEffect(NodeOperation)(input, {
      onExcessProperty: "error",
    });
    const response = yield* Effect.tryPromise(async (signal) =>
      axios.request<unknown>({
        ...(await nodePost("/node/operations", command)),
        signal,
        maxContentLength: 4096,
      }),
    );
    const { state, ...scope } = yield* Schema.decodeUnknownEffect(NodeResult)(
      response.data,
      { onExcessProperty: "error" },
    );
    if (response.status !== 200 || !isDeepStrictEqual(scope, command))
      return "unknown" as const;
    if (command.action === "stop" && state === "running")
      return "unknown" as const;
    if (command.action === "start" && state === "stopped")
      return "unknown" as const;
    return state;
  },
  Effect.catch(() => Effect.succeed("unknown" as const)),
);

// Contract discovery never advertises hardware or verified capacity.
export const nodeCapabilities = Effect.fn("nodeCapabilities")(
  function* () {
    const response = yield* Effect.tryPromise(async (signal) => {
      const { url, headers } = await nodeRequest(
        "/node/capabilities",
        undefined,
        signal,
      );
      return axios.get<unknown>(url, {
        headers,
        signal,
        proxy: false,
        maxRedirects: 0,
        timeout: 3000,
        maxContentLength: 1024,
      });
    });
    return yield* Schema.decodeUnknownEffect(NodeCapabilities)(response.data, {
      onExcessProperty: "error",
    });
  },
  Effect.catch(() => Effect.succeed(null)),
);
