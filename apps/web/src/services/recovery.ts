import "server-only";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { database } from "@repo/database";
import { sql } from "@repo/database/drizzle-orm";
import activation from "../config/activation.json";
import billing from "../config/billing.json";
import email from "../config/email.json";
import { deploymentRecovery } from "./deployment-dispatch";
import { auditCleanup } from "./security-audit";
import { capacityRecovery, repeatRecovery } from "./capacity-recovery";

const shutdown = Effect.callback<void>((resume) => {
  const stop = () => {
    remove();
    resume(Effect.void);
  };
  function remove() {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return Effect.sync(remove);
});

class RecoveryUnavailable extends Data.TaggedError("RecoveryUnavailable") {}

function load<A>(run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: () => new RecoveryUnavailable(),
  });
}

const prepare = Effect.gen(function* () {
  // Fail before any process can reserve a job from a restored queue.
  yield* load(async () => database.execute(sql`select 1`));
  const workers: Effect.Effect<void>[] = [
    deploymentRecovery,
    auditCleanup,
    ...capacityRecovery(activation.publicWorkloads),
  ];

  if (billing.checkout) {
    const { billingPolicy } = yield* load(() => import("./account-quotes"));
    const { checkout } = yield* billingPolicy();
    if (checkout) {
      const { recoverPayments } = yield* load(() => import("./payments"));
      workers.push(
        repeatRecovery(
          recoverPayments(),
          2500,
          "Payment checks unavailable. Saved orders will be checked again.",
        ),
      );
    }
  }
  if (email.enabled) {
    const { recoverNotices } = yield* load(() => import("./notice-delivery"));
    workers.push(
      repeatRecovery(
        recoverNotices(),
        5000,
        "Email delivery unavailable. Saved notifications will be checked again.",
      ),
    );
  }
  if (activation.publicWorkloads) {
    const { taskWorker } = yield* load(() => import("./task-dispatch"));
    workers.push(
      repeatRecovery(
        taskWorker(),
        5000,
        "Task delivery unavailable. Queued runs are saved.",
      ),
    );
  }

  return Effect.all(workers, { concurrency: "unbounded", discard: true });
});

export async function start() {
  const running = await Effect.runPromise(prepare);
  const root = Effect.runFork(Effect.raceFirst(shutdown, running));
  return {
    root,
    stop: () => Effect.runPromise(Fiber.interrupt(root)),
  };
}
