import settings from "./billing.json";

export function isPlanComparisonOnly(config: {
  merchantApproved: boolean;
  rateCard: unknown;
  checkout: unknown;
}) {
  return (
    config.merchantApproved === false &&
    config.rateCard === null &&
    config.checkout === null
  );
}

export const plansOnly = isPlanComparisonOnly(settings);
