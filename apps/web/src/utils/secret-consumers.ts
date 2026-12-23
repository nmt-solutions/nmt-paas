import type { ProjectServices } from "@repo/database/schema";

export const consumers = ["build", "runtime", "job"] as const;
export const buildCanaryName = "NMT_CANARY";
export type PrivateConsumer = (typeof consumers)[number];

export function allowedConsumers(
  kind: typeof ProjectServices.$inferSelect.kind,
): readonly PrivateConsumer[] {
  switch (kind) {
    case "backend":
    case "frontend":
      return ["build", "runtime"];
    case "job":
      return ["build", "job"];
    case "database":
      return [];
  }
}
