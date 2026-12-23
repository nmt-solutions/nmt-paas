import assert from "node:assert/strict";
import { test } from "node:test";
import defaults from "../../../docs/config/platform-defaults.v1.json";
import {
  loadCatalog,
  planTerms,
  postgresIdlePolicy,
} from "../src/services/platform-catalog";
import { hardwareChoices } from "../src/services/hardware-profiles";
import { fixtureEvidence } from "../test/hardware-evidence";

test("database idle time follows the current plan and fixed size", () => {
  assert.deepEqual(postgresIdlePolicy("Free", 250, null), {
    seconds: 300,
    minimum: 300,
    canDisable: false,
    alwaysOn: false,
  });
  assert.equal(postgresIdlePolicy("Free", 250, 600).seconds, 300);
  assert.equal(postgresIdlePolicy("Starter", 250).seconds, 300);
  assert.equal(postgresIdlePolicy("Starter", 250, 60).seconds, 300);
  assert.equal(postgresIdlePolicy("Starter", 250, null).seconds, null);
  assert.equal(postgresIdlePolicy("Pro", 16000).seconds, 300);
  assert.equal(postgresIdlePolicy("Pro", 16000, 60).seconds, 60);
  assert.equal(postgresIdlePolicy("Pro", 16000, null).seconds, null);
  assert.equal(postgresIdlePolicy("Pro", 18000, 300).seconds, null);
  assert.equal(postgresIdlePolicy("Pro", 56000).alwaysOn, true);
});

test("database approval needs the reviewed image, recovery and single-writer evidence", async () => {
  const { approvedPostgres } =
    await import("../src/services/postgres-admission");
  const passed = [
    "P02",
    "P03",
    "P04",
    "P07",
    "P08",
    "P09",
    "P11",
    "P12",
    "P13",
    "P15",
  ];
  const review = { enabled: true, image: "sha256:" + "a".repeat(64), passed };
  assert.equal(approvedPostgres(review), true);
  assert.equal(approvedPostgres({ ...review, enabled: false }), false);
  assert.equal(approvedPostgres({ ...review, image: "postgres:18.6" }), false);
  for (const missing of passed) {
    assert.equal(
      approvedPostgres({
        ...review,
        passed: passed.filter((gate) => gate !== missing),
      }),
      false,
    );
  }
});

test("hardware requires matching measurements for the runtime, workload, volume and plan", () => {
  const free = planTerms("Free");
  const evidence = fixtureEvidence();
  const report = evidence.profiles.find((item) => item.profileId === "pg-0.25");
  assert.ok(report);
  assert.deepEqual(hardwareChoices(free, "database", evidence), [
    {
      catalogVersion: "2026-11-07.3",
      profileId: "pg-0.25",
      cpuMillicores: 250,
      memoryBytes: 1_000_000_000,
      milliCu: 250,
      storageBytes: 1_000_000_000,
    },
  ]);
  assert.deepEqual(hardwareChoices(free, "backend", evidence), []);
  assert.equal(hardwareChoices(free, "frontend", evidence).length, 1);

  for (const change of [
    { catalogVersion: "old" },
    { runtime: { ...evidence.runtime, bundledQemu: "other" } },
    {
      runtime: {
        ...evidence.runtime,
        hostBaseline: {
          ...evidence.runtime.hostBaseline,
          kernelRelease: "other",
        },
      },
    },
    { profiles: [report, { ...report, status: "FAILED" }] },
    ...[
      { workload: "backend" },
      { status: "UNTESTED" },
      { passed: ["P01"] },
      { passed: ["P02", "P03", "P07", "P08"] },
      { report: "" },
      { report: "   " },
      { cpuMillicores: 500 },
      { memoryBytes: 1_073_741_824 },
      { storageBytes: 2_000_000_000 },
      { profileId: "pg-0.5" },
      { scratchBytes: 1 },
    ].map((edit) => ({ profiles: [{ ...report, ...edit }] })),
  ]) {
    assert.deepEqual(
      hardwareChoices(free, "database", { ...evidence, ...change }),
      [],
    );
  }
});

test("only the approved version, runtime, units and exact plan terms load", () => {
  const catalog = loadCatalog(defaults);
  assert.equal(catalog.catalogVersion, "2026-11-07.3");
  assert.equal(catalog.runtime.hostBaseline.revision, "2026-11-16.1");
  assert.equal(catalog.units.oneCuHourInMilliCuMilliseconds, 3_600_000_000);
  assert.equal(catalog.plans.free.maxProjects, null);
  assert.equal(catalog.plans.starter.maxJobServices, null);
  assert.equal(catalog.plans.pro.maxLongLivedInstances, null);

  for (const change of [
    { schemaVersion: 2 },
    { catalogVersion: "2026-11-07.4" },
    { units: { ...defaults.units, GB: 1_073_741_824 } },
    { runtime: { ...defaults.runtime, allowPublicRuncFallback: true } },
    {
      plans: {
        ...defaults.plans,
        free: { ...defaults.plans.free, maxActiveCu: null },
      },
    },
    {
      computeProfiles: {
        ...defaults.computeProfiles,
        "free-256": { cpuMillicores: 500, memoryBytes: 256000000, cu: 0.25 },
      },
    },
    {
      postgresqlCatalog: { ...defaults.postgresqlCatalog, fixedCuSizes: [0.3] },
    },
    { buildProfiles: {} },
  ]) {
    assert.throws(() => loadCatalog({ ...defaults, ...change }));
  }
});
