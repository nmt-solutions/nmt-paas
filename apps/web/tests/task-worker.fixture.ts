import "./task-submission-fixture";
import evidence from "../src/config/hardware-evidence.json";
import { fixtureEvidence } from "../test/hardware-evidence";
import * as Effect from "effect/Effect";
import type { TaskGuest } from "../src/services/task-broker";
import type { ConsoleSubmission } from "../src/services/task-submission";

export type ReplicaRequest =
  | { submit: typeof ConsoleSubmission.Type; ownerId: string }
  | { notification: string }
  | { guest: TaskGuest }
  | { reconcile: true };

const review = fixtureEvidence();
for (const profile of review.profiles) {
  profile.measurements.hostId = process.argv[2]!;
}
Object.assign(evidence, review);
const { taskWorker } = await import("../src/services/task-dispatch");
const { submitTask } = await import("../src/services/task-submission");
const { dispatchTask, reconcileExecutions } =
  await import("../src/services/bounded-executions");
const { exchangeGuest } = await import("../src/services/task-broker");

// Give the test deterministic control of duplicate deliveries even when
// BullMQ would route both copies to the same worker.
async function handle(request: ReplicaRequest) {
  if ("submit" in request)
    return Effect.runPromise(submitTask(request.ownerId, request.submit));
  if ("notification" in request)
    return Effect.runPromise(dispatchTask(request.notification));
  if ("guest" in request)
    return Effect.runPromise(exchangeGuest(request.guest));
  return Effect.runPromise(reconcileExecutions());
}

process.on("disconnect", () => process.exit(0));
process.on("message", async (request: ReplicaRequest) => {
  try {
    const result = await handle(request);
    process.send!({ result });
  } catch {
    process.send!({ rejected: true });
  }
});
process.send!("ready");
await Effect.runPromise(taskWorker());
