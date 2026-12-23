import defaults from "../../../docs/config/platform-defaults.v1.json" with { type: "json" };

// Synthetic measurements for disposable console and adapter tests only.
export function fixtureEvidence() {
  function sample(
    workload: string,
    profileId: string,
    cpuMillicores: number,
    memoryBytes: number,
    storageBytes: number,
  ) {
    return {
      workload,
      profileId,
      cpuMillicores,
      memoryBytes,
      storageBytes,
      status: "VALIDATED",
      report: "fixture-only",
      passed: ["P02", "P03", "P07", "P08", "P09"],
    };
  }

  return {
    catalogVersion: "2026-11-07.3",
    runtime: structuredClone(defaults.runtime),
    profiles: [
      sample("frontend", "free-256", 500, 256000000, 256000000),
      sample("frontend", "standard-1g", 1000, 1000000000, 1000000000),
      sample("frontend", "standard-1g", 1000, 1000000000, 2000000000),
      sample("backend", "small-512", 500, 512000000, 1000000000),
      sample("database", "pg-0.25", 250, 1000000000, 1000000000),
      sample("database", "pg-2", 2000, 8000000000, 10000000000),
      sample("task-attempt", "free-256", 500, 256000000, 256000000),
      sample("customer-hook-attempt", "small-512", 500, 512000000, 1000000000),
    ],
  };
}
