import activation from "../config/activation.json";
import settings from "../config/releases.json";

// Build checks and the live service must agree. Keep this module independent
// of the database, provider clients and worker startup.
export const releaseChecks = {
  P02: "Validate the hardware profiles offered to customers",
  P03: "Measure resource overhead under load",
  P04: "Verify isolation of management traffic",
  P05: "Test isolated BuildKit builds",
  P06: "Verify separation of build and runtime secrets",
  P07: "Test persistent volume quotas and durability",
  P13: "Verify writer fencing after node loss",
  P14: "Test private GHCR image delivery",
  P15: "Verify the path from WorkOS sign-in to a live GitHub app deployment",
};
const required = Object.keys(releaseChecks) as (keyof typeof releaseChecks)[];
const approvals: string[] = settings.passed;
export const missingReleaseChecks = required.filter(
  (id) => !approvals.includes(id),
);
export const releaseKeysValid =
  settings.sourcePublicKey !== settings.publisherPublicKey &&
  /^[a-f0-9]{64}$/.test(settings.sourcePublicKey) &&
  /^[a-f0-9]{64}$/.test(settings.publisherPublicKey);
export const releasesEnabled =
  activation.publicWorkloads === true &&
  settings.enabled === true &&
  missingReleaseChecks.length === 0 &&
  releaseKeysValid;
