import { appendFileSync } from "node:fs";

let summary;

// Only the deployment entry point publishes results. The rollback tests
// deliberately exercise failures on the verification runner.
export function startReleaseReport(path) {
  summary = path;
}

// The host holds a single lock and SSH session until commit or rollback.
// Record each operation without restarting that session between Actions steps.
export async function releaseStep(name, operation) {
  if (!summary) return operation();

  console.log("::group::" + name);
  let result = "Failed";
  try {
    const value = await operation();
    result = "Passed";
    return value;
  } finally {
    console.log("::endgroup::");
    if (result === "Failed") console.error("::error::" + name + " failed.");
    // Reporting must never interrupt rollback or turn a commit into a retry.
    try {
      appendFileSync(summary, "- " + result + " · " + name + "\n");
    } catch {
      console.warn("::warning::Could not write the production step summary.");
    }
  }
}
