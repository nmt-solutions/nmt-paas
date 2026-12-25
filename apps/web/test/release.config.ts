import { defineConfig } from "@playwright/test";

// Keep this an explicit allowlist. The test tree also contains host-only
// rehearsals, and those must never be discovered by a local acceptance run.
const batches = {
  services: { "postgres/service-combinations": 16 },
  owners: {
    "console/activation": 2,
    "console/ownership": 7,
    "console/service-credentials": 11,
  },
  releases: {
    "console/automatic-releases": 3,
    "console/production-replacement": 1,
  },
  holds: { "console/job-compatibility": 1, "console/linked-api": 1 },
  usage: { "console/compute-reservations": 2, "console/compute-suspension": 1 },
  billing: { "console/payments": 5, "console/renewals": 6 },
  workers: { "console/task-checkpoints": 1, "console/task-cleanup": 1 },
  recovery: { "postgres/restore-interrupted": 1, "postgres/restore-time": 1 },
  retirement: { "console/service-retirement": 1, "postgres/deletion": 1 },
};

export default defineConfig({
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: [["list"], ["./release-reporter.ts"]],
  projects: Object.entries(batches).map(([name, required]) => ({
    name,
    metadata: { required },
    testMatch: Object.keys(required).map((file) => "**/" + file + ".spec.ts"),
    outputDir: "../.next/release/" + name,
  })),
});
