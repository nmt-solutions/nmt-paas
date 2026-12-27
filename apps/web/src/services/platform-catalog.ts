import "server-only";
import { randomInt } from "node:crypto";
import { catalog, planNames, planTerms } from "./plan-terms";
export {
  catalog,
  planNames,
  planTerms,
  loadCatalog,
  minimumScheduleMinutes,
} from "./plan-terms";

// Entitlement alone never enables a profile in Hardware.
export function billingPlan(name: (typeof planNames)[number]) {
  const plan = planTerms(name);
  return {
    name,
    monthlyCuHours: plan.monthlyCuHours,
    computeProfiles: plan.computeProfiles,
    postgresSizes: catalog.postgresqlCatalog.fixedCuSizes.filter(
      (size) => size <= plan.postgresql.maxFixedCu,
    ),
    buildProfile: plan.buildProfile,
  };
}

// Attempt one is the initial execution. Full jitter samples every millisecond
// from zero through the capped exponential delay, inclusive.
export function taskRetryTime(
  finishedAt: number,
  attempt: number,
  deadline: number,
  sample: (exclusiveMaximum: number) => number = randomInt,
) {
  const { retryBaseDelaySeconds, retryMaximumDelaySeconds } =
    catalog.executionDefaults;
  const ceiling = Math.min(
    retryMaximumDelaySeconds,
    retryBaseDelaySeconds * 2 ** (attempt - 1),
  );
  const due = finishedAt + sample(ceiling * 1000 + 1);
  return due < deadline ? due : null;
}

// Reapply current terms on every read. An old paid opt-out cannot override
// Free after a downgrade. Null is an explicit opt-out, undefined the default.
export function postgresIdlePolicy(
  plan: string,
  milliCu: number,
  requested?: number | null,
) {
  const terms = planTerms(plan).postgresql;
  const sizes = catalog.postgresqlCatalog;
  const alwaysOn =
    sizes.fixedAboveAutoscalingMaximumAlwaysOn &&
    milliCu > sizes.maximumAutoscalingCu * 1000;
  const minimum = Math.max(
    terms.minimumIdleSuspendSeconds,
    sizes.minimumIdleSuspendSeconds,
  );
  const canDisable = terms.allowDisableIdleSuspend;
  let seconds: number | null = terms.defaultIdleSuspendSeconds;
  if (alwaysOn || (canDisable && requested === null)) {
    seconds = null;
  } else if (
    canDisable &&
    requested != null &&
    Number.isSafeInteger(requested) &&
    requested >= minimum
  ) {
    seconds = requested;
  }
  return { seconds, minimum, canDisable, alwaysOn };
}
