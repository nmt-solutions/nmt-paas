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
  maintenance: {
    "console/node-maintenance": 1,
    "console/node-enrollment": 1,
    "console/provisioning-policy": 3,
  },
  incidents: {
    "console/execution-recovery": 1,
    "postgres/node-recovery": 1,
  },
  custody: { "console/admin-audit": 1, "console/scoped-secrets": 5 },
  // Each restore restarts management on a new physical PostgreSQL copy.
  "console-restore": { "console/control-recovery": 1 },
  "writer-restore": { "postgres/control-recovery": 1 },
  onboarding: { "postgres/first-customer": 1 },
  account: { "console/account": 10, "console/account-quotes": 1 },
  versions: { "console/job-releases": 1 },
  "existing-capacity": {
    "console/existing-host": 1,
    "console/existing-host-failure": 1,
  },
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
