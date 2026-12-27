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
      measurements: {
        hostId: "1".repeat(64),
        bundleDigest: "3".repeat(64),
        samples: 100,
        p99: {
          cpuMillicores: 100,
          memoryBytes: 500000000,
          filesystemBytes: 30000000,
          protectedBytes: workload === "database" ? 1000000000 : 0,
          imageBytes: 320000000,
          platformCpuMillicores: 400,
          platformMemoryBytes: 1000000000,
          platformDiskBytes: 1000000000,
        },
      },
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
