import "server-only";
import { createHash } from "node:crypto";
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

const planName = Schema.decodeUnknownSync(
  Schema.Literals(["Free", "Starter", "Pro"]),
);

export function planTerms(name: string) {
  const plans = {
    Free: catalog.plans.free,
    Starter: catalog.plans.starter,
    Pro: catalog.plans.pro,
  };
  return plans[planName(name)];
}
