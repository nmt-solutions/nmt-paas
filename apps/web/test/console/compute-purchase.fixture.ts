import { once } from "node:events";
import * as Effect from "effect/Effect";
import { accountPlan } from "../../src/services/account";
import {
  applyVerifiedComputePurchase,
  applyVerifiedComputeUpgrade,
  CarryForwardMonths,
} from "../../src/services/compute-purchases";

// Only the fixture supplies a verified entitlement. Keep payment collection
// and privileged mutations out of the console and its HTTP handlers.
const [input] = await once(process, "message");
const { ownerId } = input;
const { monthStart } = await Effect.runPromise(accountPlan(ownerId));
if (input.plan) {
  await Effect.runPromise(
    applyVerifiedComputeUpgrade({
      ownerId,
      monthStart,
      plan: input.plan,
      includedMilliCuMs: input.includedMilliCuMs,
    }),
  );
} else {
  const purchase = applyVerifiedComputePurchase({
    ownerId,
    monthStart,
    purchaseId: input.purchaseId,
    cuHours: input.cuHours,
  });
  await Effect.runPromise(
    input.months === undefined
      ? purchase
      : purchase.pipe(Effect.provideService(CarryForwardMonths, input.months)),
  );
}
process.exit(0);
