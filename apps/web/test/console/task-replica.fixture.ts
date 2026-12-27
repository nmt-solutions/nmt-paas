import { once } from "node:events";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";

if (!/[\\/]\.console-e2e-[^\\/]+[\\/]web$/.test(process.cwd()))
  throw new Error("Expected isolated console");

process.on("disconnect", () => process.exit(0));
const [notification] = await once(process, "message");
const worker: typeof import("../../src/services/bounded-executions") =
  await import(
    pathToFileURL(resolve("src/services/bounded-executions.ts")).href
  );
await Effect.runPromise(worker.dispatchTask(notification));
// The fixture kills this process while the guest reply is still in flight.
process.exit(1);
