import "server-only";
import { createHash, randomInt } from "node:crypto";
import * as Schema from "effect/Schema";
import defaults from "../../../../docs/config/platform-defaults.v1.json";

// Pin the complete reviewed JSON, including units, plan references and runtime
// settings. Even a plausible change under an existing version needs review.
const approvedSnapshot =
  "30407168cacfd9fb21a8c474514c5523d4f6e966ea22be224f249003650bda83";
const Catalog = Schema.declare<typeof defaults>(
  (input): input is typeof defaults => {
    const json = JSON.stringify(input);
    return (
      !!json &&
      createHash("sha256").update(json).digest("hex") === approvedSnapshot
    );
  },
  { title: "Platform catalog 2026-11-07.3 / host baseline 2026-11-16.1" },
);

export const loadCatalog = Schema.decodeUnknownSync(Catalog);
export const catalog = loadCatalog(defaults);
export const minimumScheduleMinutes = Math.ceil(
  catalog.executionDefaults.minimumScheduleIntervalSeconds / 60,
);

export const planNames = ["Free", "Starter", "Pro"] as const;
const planName = Schema.decodeUnknownSync(Schema.Literals(planNames));

export function planTerms(name: string) {
  const plans = {
    Free: catalog.plans.free,
    Starter: catalog.plans.starter,
    Pro: catalog.plans.pro,
  };
  return plans[planName(name)];
}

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
