import "./task-submission-fixture";
import evidence from "../src/config/hardware-evidence.json";
import { fixtureEvidence } from "../test/hardware-evidence";
import * as Effect from "effect/Effect";

const review = fixtureEvidence();
for (const profile of review.profiles) {
  profile.measurements.hostId = process.argv[2]!;
}
Object.assign(evidence, review);
const { taskWorker } = await import("../src/services/task-dispatch");
await Effect.runPromise(taskWorker());
