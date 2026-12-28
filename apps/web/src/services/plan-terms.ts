import { createHash } from "node:crypto";
import * as Schema from "effect/Schema";
import defaults from "../../../../docs/config/platform-defaults.v1.json" with { type: "json" };

// Pin the complete reviewed JSON, including units, plan references and runtime
// settings. Even a plausible change under an existing version needs review.
const approvedSnapshot =
  "5ec74783e7cb8c2d3519220777a867fc65efa862828ceb3c47fde64eb64273f8";
const Catalog = Schema.declare<typeof defaults>(
  (input): input is typeof defaults => {
    const json = JSON.stringify(input);
    return (
      !!json &&
      createHash("sha256").update(json).digest("hex") === approvedSnapshot
    );
  },
  { title: "Platform catalog 2026-11-07.3 / host baseline 2026-12-27.1" },
);

export const loadCatalog = Schema.decodeUnknownSync(Catalog);
export const catalog = loadCatalog(defaults);
export const minimumScheduleMinutes = Math.ceil(
  catalog.executionDefaults.minimumScheduleIntervalSeconds / 60,
);

export const planNames = ["Free", "Starter", "Pro"] as const;
const planName = Schema.decodeUnknownSync(Schema.Literals(planNames));

// The pinned catalog orders tiers by increasing entitlement. An in-flight
// operation keeps its original, narrower limits even after an upgrade.
export function coversIssuedPlan(current: string, issued: string) {
  return (
    planNames.indexOf(planName(current)) >= planNames.indexOf(planName(issued))
  );
}

export function planTerms(name: string) {
  const plans = {
    Free: catalog.plans.free,
    Starter: catalog.plans.starter,
    Pro: catalog.plans.pro,
  };
  return plans[planName(name)];
}
