import activation from "../config/activation.json";
import settings from "../config/releases.json";

// Build checks and the live service must agree. Keep this module independent
// of the database, provider clients and worker startup.
const required = [
  "P02",
  "P03",
  "P04",
  "P05",
  "P06",
  "P07",
  "P13",
  "P14",
  "P15",
];
const approvals: string[] = settings.passed;
export const missingReleaseChecks = required.filter(
  (id) => !approvals.includes(id),
);
export const releasesEnabled =
  activation.publicWorkloads === true &&
  settings.enabled === true &&
  missingReleaseChecks.length === 0 &&
  settings.sourcePublicKey !== settings.publisherPublicKey &&
  /^[a-f0-9]{64}$/.test(settings.sourcePublicKey) &&
  /^[a-f0-9]{64}$/.test(settings.publisherPublicKey);
