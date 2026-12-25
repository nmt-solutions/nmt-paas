import "server-only";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { RuntimeLogEvent } from "@repo/api-sdk/runtime-logs";
import type { LogSelection } from "@repo/database/access-layer/deployment-logs.dal";
import { DeploymentReads, InspectionNotFound } from "./deployment-inspection";
import cpApiClient from "./cp-api-client";

class LogProviderFailed extends Schema.TaggedError<LogProviderFailed>()(
  "LogProviderFailed",
  {},
) {}

const genericFailure = "Failed to read runtime logs.";
const providerMessage = Schema.Literals([
  "Failed to read deployment logs.",
  "Runtime log connection ended unexpectedly. Reconnect to select the current runtime.",
]);

function publicEvent(event: RuntimeLogEvent): RuntimeLogEvent {
  // Provider diagnostics are untrusted, even when delivered in a valid SSE frame.
  if (event.type === "error" && !Schema.is(providerMessage)(event.message)) {
    return { type: "error", message: genericFailure };
  }
  return event;
}

export class RuntimeLogProvider extends Context.Service<
  RuntimeLogProvider,
  {
    subscribe: (
      selection: LogSelection,
      emit: (event: RuntimeLogEvent) => void,
    ) => Effect.Effect<void, LogProviderFailed>;
  }
>()("web/services/RuntimeLogProvider") {
  static readonly layer = Layer.succeed(RuntimeLogProvider, {
    subscribe: ({ appId, deploymentId }, emit) =>
      joinedRequest({
        try: (signal) =>
          cpApiClient.streamRuntimeLogs(
            appId,
            deploymentId,
            () => {},
            signal,
            emit,
          ),
        catch: () => new LogProviderFailed(),
      }),
  });
}

export const runtimeLogStream = Effect.fn("runtimeLogStream")(function* (
  selection: LogSelection,
  checkAccess: Effect.Effect<void, unknown>,
) {
  const { deploymentId } = selection;
  const provider = yield* RuntimeLogProvider;
  const store = yield* DeploymentReads;
  // Recheck the pinned deployment, even while the browser is in the background.
  // A successful replacement must not switch a running subscription.
  const monitor = Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep("2500 millis");
      yield* checkAccess;
      const deployment = yield* store.selected(selection);
      if (deployment?.status !== "success") {
        return yield* new InspectionNotFound({ resource: "Deployment" });
      }
    }
  });
  // The callback fiber belongs to the response stream, not the GET handler.
  // Closing its scope interrupts the SDK's fetch even while a read is pending.
  return Stream.callback<RuntimeLogEvent>(
    (queue) =>
      Effect.gen(function* () {
        let identified = false;
        let failure: RuntimeLogEvent = {
          type: "error",
          message: genericFailure,
        };
        const subscription = provider.subscribe(selection, (event) => {
          if (event.type === "error") {
            // An error is already conclusive. A broken host may never send
            // the matching end frame. Stop the SDK reader and emit both here.
            failure = publicEvent(event);
            throw new LogProviderFailed();
          }
          if (!Queue.offerUnsafe(queue, event)) {
            // A slow reader must reconnect rather than silently lose protocol events.
            throw new LogProviderFailed();
          }
          if (event.type === "runtime") identified = true;
        });

        // Only the handshake has a deadline. A live application may be silent.
        const handshake = Effect.gen(function* () {
          yield* Effect.sleep("15 seconds");
          if (!identified) return yield* new LogProviderFailed();
          return yield* Effect.never;
        });

        yield* Effect.raceAllFirst([subscription, handshake, monitor]).pipe(
          Effect.catch(() =>
            Effect.gen(function* () {
              if (!identified) {
                yield* Queue.offer(queue, { type: "runtime", deploymentId });
              }
              yield* Queue.offer(queue, failure);
              yield* Queue.offer(queue, { type: "end", reason: "error" });
            }),
          ),
        );
        yield* Queue.end(queue);
      }),
    { bufferSize: 1024 },
  );
});
