import assert from "node:assert/strict";
import { test } from "node:test";
import defaults from "../../../docs/config/platform-defaults.v1.json";
import {
  loadCatalog,
  planTerms,
  postgresIdlePolicy,
  taskRetryTime,
} from "../src/services/platform-catalog";
import {
  hardwareChoices,
  platformHardware,
  postgresSizes,
} from "../src/services/hardware-profiles";
import { fixtureEvidence } from "../test/hardware-evidence";
import { startDemands } from "../src/services/capacity-policy";

test("an empty fleet offers plan sizes without creating physical capacity", () => {
  const evidence = { profiles: [] };
  for (const plan of ["Free", "Starter", "Pro"]) {
    const terms = planTerms(plan);
    const build = platformHardware(terms, "frontend", "build", evidence);
    assert.ok(build);
    assert.deepEqual(
      startDemands({ plan, workload: "build", hardware: build }, evidence),
      [],
    );
    for (const kind of ["frontend", "backend", "job", "database"] as const) {
      const [hardware] = hardwareChoices(terms, kind, evidence);
      assert.ok(hardware);
      const workload = kind === "job" ? "task-attempt" : kind;
      assert.deepEqual(
        startDemands({ plan, workload, hardware }, evidence),
        [],
      );
    }
    assert.equal(
      platformHardware(terms, "database", "maintenance", evidence),
      undefined,
    );
    assert.deepEqual(
      hardwareChoices(terms, "frontend", { profiles: [{ status: "FAILED" }] }),
      [],
    );
  }
});

test("host reservations cover the guest and overhead in separate whole pages", () => {
  const evidence = fixtureEvidence();
  const terms = planTerms("Free");
  const [database] = hardwareChoices(terms, "database", evidence);
  const [app] = hardwareChoices(terms, "frontend", evidence);

  const request = {
    plan: "Free",
    workload: "database",
    hardware: database!,
  } as const;
  const memory = () =>
    startDemands(request, evidence)[0]!.allocation.memoryBytes;
  assert.equal(memory(), 1_000_001_536 + 1_073_741_824);

  const pg = evidence.profiles.find((item) => item.profileId === "pg-0.25")!;
  pg.measurements.p99.memoryBytes = 1_200_000_001;
  assert.equal(memory(), 1_000_001_536 + 1_500_000_256);
  assert.equal(database!.memoryBytes, 1_000_000_000);

  const [aligned] = startDemands(
    { plan: "Free", workload: "frontend", hardware: app! },
    evidence,
  );
  assert.equal(aligned!.allocation.memoryBytes, 256_000_000 + 1_073_741_824);
});

test("full jitter uses a five-second exponential window capped at fifteen minutes and never reaches the deadline", () => {
  const stopped = 1_000_000;
  const deadline = 2_000_000;
  const earliest = () => 0;
  const latest = (exclusive: number) => exclusive - 1;
  assert.equal(taskRetryTime(stopped, 1, deadline, earliest), stopped);
  assert.equal(taskRetryTime(stopped, 1, deadline, latest), 1_005_000);
  assert.equal(taskRetryTime(stopped, 2, deadline, latest), 1_010_000);
  assert.equal(taskRetryTime(stopped, 8, deadline, latest), 1_640_000);
  assert.equal(taskRetryTime(stopped, 9, deadline, latest), 1_900_000);
  assert.equal(taskRetryTime(stopped, 10, deadline, latest), 1_900_000);
  assert.equal(taskRetryTime(stopped, 2, 1_010_000, latest), null);
  assert.equal(taskRetryTime(stopped, 2, stopped, earliest), null);
});

test("PostgreSQL offers only measured fixed sizes and uninterrupted autoscaling ranges on this volume", () => {
  const evidence = fixtureEvidence();
  const base = evidence.profiles.find((item) => item.profileId === "pg-0.25")!;
  const [current] = hardwareChoices(planTerms("Free"), "database", evidence);
  const sizes = [
    0.25,
    0.5,
    0.75,
    ...Array.from({ length: 57 }, (_, i) => i + 1),
  ];
  evidence.profiles = sizes.map((cu) => ({
    ...structuredClone(base),
    profileId: "pg-" + cu,
    cpuMillicores: 1000 * cu,
    memoryBytes: 4_000_000_000 * cu,
  }));
  const choices = (plan: string) =>
    postgresSizes(plan, current!, evidence, base.measurements);
  const fixed = (plan: string) => choices(plan).map((size) => size.cu);
  const maxima = (min: number) =>
    choices("Pro").find((size) => size.cu === min)?.maxima;
  assert.deepEqual(fixed("Free"), [0.25, 0.5, 1, 2]);
  assert.deepEqual(
    fixed("Starter"),
    [0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  );
  assert.deepEqual(
    fixed("Pro").slice(18),
    [
      18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46, 48, 50, 52,
      54, 56,
    ],
  );
  assert.deepEqual(maxima(8), [9, 10, 11, 12, 13, 14, 15, 16]);
  assert.deepEqual(maxima(0.25), [0.5, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(maxima(16), []);
  assert.deepEqual(maxima(18), []);
  evidence.profiles.find((p) => p.profileId === "pg-2")!.measurements.hostId =
    "5".repeat(64);
  evidence.profiles.find((p) => p.profileId === "pg-11")!.status = "UNTESTED";
  Reflect.deleteProperty(
    evidence.profiles.find((p) => p.profileId === "pg-16")!,
    "measurements",
  );
  assert.deepEqual(maxima(0.25), [0.5, 1]);
  assert.deepEqual(maxima(8), [9, 10]);
  assert.deepEqual(maxima(14), [15]);
  assert.deepEqual(fixed("Free"), [0.25, 0.5, 1]);
});

test("PostgreSQL sizes follow the writer's host and bundle regardless of report order", () => {
  const evidence = fixtureEvidence();
  const base = evidence.profiles.find((item) => item.profileId === "pg-0.25")!;
  const [current] = hardwareChoices(planTerms("Free"), "database", evidence);
  const second = structuredClone(base);
  second.measurements.hostId = "2".repeat(64);
  evidence.profiles.push(second, {
    ...second,
    profileId: "pg-0.5",
    cpuMillicores: 500,
    memoryBytes: 2_000_000_000,
  });
  const sizes = (host: typeof base.measurements) =>
    postgresSizes("Free", current!, evidence, host).map((item) => item.cu);
  assert.deepEqual(sizes(second.measurements), [0.25, 0.5]);
  evidence.profiles.reverse();
  assert.deepEqual(sizes(base.measurements), [0.25]);
  assert.deepEqual(
    sizes({ ...base.measurements, bundleDigest: "4".repeat(64) }),
    [],
  );
  evidence.profiles.push(second);
  assert.deepEqual(sizes(second.measurements), []);
  assert.deepEqual(sizes(base.measurements), [0.25]);
});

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

test("only a reviewed earlier PostgreSQL minor and its exact image can move to the catalog pin", async () => {
  const { postgresUpgrade } =
    await import("../src/services/postgres-admission");
  const from = { version: "18.4", image: "sha256:" + "a".repeat(64) };
  const to = { version: "18.6", image: "sha256:" + "b".repeat(64) };
  const approval = { image: to.image, backups: true, upgrade: { from, to } };
  assert.deepEqual(postgresUpgrade(approval, from), { from, to });
  assert.equal(
    postgresUpgrade({ image: to.image, backups: true }, from),
    undefined,
  );
  assert.equal(
    postgresUpgrade({ ...approval, backups: false }, from),
    undefined,
  );
  assert.equal(
    postgresUpgrade({ ...approval, image: from.image }, from),
    undefined,
  );
  assert.equal(
    postgresUpgrade(approval, { ...from, version: "18.3" }),
    undefined,
  );
  assert.equal(
    postgresUpgrade(approval, { ...from, image: to.image }),
    undefined,
  );
  for (const version of ["17.6", "18.6", "18.7", "18.04", "18.4.1"]) {
    const source = { ...from, version };
    assert.equal(
      postgresUpgrade({ ...approval, upgrade: { from: source, to } }, source),
      undefined,
    );
  }
  for (const image of [to.image, "sha256:" + "0".repeat(64), "postgres:18.4"]) {
    const source = { ...from, image };
    assert.equal(
      postgresUpgrade({ ...approval, upgrade: { from: source, to } }, source),
      undefined,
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
  const missingMeasurements = structuredClone(report);
  Reflect.deleteProperty(missingMeasurements, "measurements");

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
    { profiles: [missingMeasurements] },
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
  assert.equal(catalog.runtime.hostBaseline.revision, "2026-12-27.1");
  assert.equal(catalog.runtime.hostBaseline.kernelRelease, "7.0.0-48-generic");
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
