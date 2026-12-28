import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ServiceHardware, ProjectServices } from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";
import { releasesEnabled } from "./release-policy";
import reports from "../config/hardware-evidence.json";

export const RuntimeEvidence = Context.Reference<unknown>(
  "web/services/RuntimeEvidence",
  {
    defaultValue: () => reports,
  },
);

const amount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Measurements = Schema.Struct({
  hostId: digest,
  bundleDigest: digest,
  samples: Schema.Int.check(Schema.isGreaterThan(0)),
  p99: Schema.Struct({
    cpuMillicores: amount,
    memoryBytes: amount,
    filesystemBytes: amount,
    protectedBytes: amount,
    imageBytes: amount,
    platformCpuMillicores: amount,
    platformMemoryBytes: amount,
    platformDiskBytes: amount,
  }),
});

const Evidence = Schema.Struct({
  catalogVersion: Schema.Literal(catalog.catalogVersion),
  runtime: Schema.Unknown,
  profiles: Schema.Array(
    Schema.Struct({
      workload: Schema.String,
      profileId: Schema.String,
      cpuMillicores: Schema.Int,
      memoryBytes: Schema.Int,
      storageBytes: Schema.Int,
      status: Schema.String,
      report: Schema.NonEmptyString.check(Schema.isTrimmed()),
      passed: Schema.Array(Schema.String),
      measurements: Schema.optional(Measurements),
    }),
  ),
});
export const decodeEvidence = Schema.decodeUnknownOption(Evidence, {
  onExcessProperty: "error",
});

type Report = (typeof Evidence.Type.profiles)[number];

export function reviewedProfiles(evidence: unknown) {
  const decoded = decodeEvidence(evidence);
  if (
    Option.isNone(decoded) ||
    !isDeepStrictEqual(decoded.value.runtime, catalog.runtime)
  )
    return [];
  return decoded.value.profiles;
}

// A second host can qualify independently. Conflicting reports for the
// same host and size must never be resolved by picking the first report.
export function approvedReports(
  profiles: readonly Report[],
  workload: string,
  profileId: string,
  storageBytes?: number,
) {
  const reports = profiles.filter(
    (item) =>
      item.workload === workload &&
      item.profileId === profileId &&
      (storageBytes === undefined || item.storageBytes === storageBytes),
  );
  if (reports.length > 1 && reports.some((item) => !item.measurements))
    return [];

  const required = ["P02", "P03"];
  if (workload === "build") required.push("P05");
  if (["frontend", "backend", "database"].includes(workload))
    required.push("P07");
  if (workload === "database") required.push("P08", "P09");

  return reports.filter(
    (report) =>
      report.status === "VALIDATED" &&
      required.every((id) => report.passed.includes(id)) &&
      (workload !== "database" || report.measurements) &&
      !reports.some(
        (other) =>
          other !== report &&
          other.measurements?.hostId === report.measurements?.hostId,
      ),
  );
}

type Kind = typeof ProjectServices.$inferSelect.kind;
type Terms = ReturnType<typeof planTerms>;

function buildProfile(profileId: string) {
  return Object.entries(catalog.buildProfiles).find(
    ([id]) => id === profileId,
  )?.[1];
}

// With an empty fleet, the catalog describes requests, never allocations.
// A malformed or incompatible report must not turn into an empty fleet.
export function emptyFleet(evidence: unknown) {
  if (!releasesEnabled) return false;
  if (isDeepStrictEqual(evidence, { profiles: [] })) return true;
  const decoded = decodeEvidence(evidence);
  return (
    Option.isSome(decoded) &&
    decoded.value.profiles.length === 0 &&
    isDeepStrictEqual(decoded.value.runtime, catalog.runtime)
  );
}

// These two classes have no customer-selectable CPU or disk input. Builds
// follow the current tier. Backup maintenance uses its own reviewed envelope.
export function platformHardware(
  terms: Terms,
  kind: Kind,
  workload: "maintenance" | "build",
  evidence: unknown,
): ServiceHardware | undefined {
  if ((kind === "database") !== (workload === "maintenance")) return;
  const profileId = workload === "build" ? terms.buildProfile : "maintenance";
  if (workload === "build" && emptyFleet(evidence)) {
    const build = buildProfile(profileId);
    if (!build) return;
    return {
      catalogVersion: catalog.catalogVersion,
      profileId,
      cpuMillicores: build.cpuMillicores,
      memoryBytes: build.memoryBytes,
      storageBytes: build.scratchBytes,
      milliCu: build.cu * 1000,
    };
  }
  const reports = approvedReports(
    reviewedProfiles(evidence),
    workload,
    profileId,
  );
  const [report] = reports;
  if (
    !report ||
    reports.some(
      (item) =>
        item.cpuMillicores !== report.cpuMillicores ||
        item.memoryBytes !== report.memoryBytes ||
        item.storageBytes !== report.storageBytes,
    )
  )
    return;
  const { cpuMillicores, memoryBytes, storageBytes } = report;
  if (cpuMillicores <= 0 || memoryBytes <= 0 || storageBytes <= 0) return;
  let milliCu = 0;
  if (workload === "build") {
    const build = buildProfile(profileId);
    if (
      !build ||
      build.cpuMillicores !== cpuMillicores ||
      build.memoryBytes !== memoryBytes ||
      build.scratchBytes !== storageBytes
    )
      return;
    milliCu = build.cu * 1000;
  }
  return {
    catalogVersion: catalog.catalogVersion,
    profileId,
    cpuMillicores,
    memoryBytes,
    storageBytes,
    milliCu,
  };
}

function entitledSizes(terms: Terms, kind: Kind) {
  if (kind === "database") {
    const pg = catalog.postgresqlCatalog;
    return pg.fixedCuSizes
      .filter((cu) => cu <= terms.postgresql.maxFixedCu)
      .map((cu) => ({
        profileId: "pg-" + cu,
        cpuMillicores: cu * pg.cpuMillicoresPerCu,
        memoryBytes: cu * pg.memoryBytesPerCu,
        milliCu: cu * 1000,
      }));
  }

  return Object.entries(catalog.computeProfiles)
    .filter(([id]) => terms.computeProfiles.includes(id))
    .map(([profileId, profile]) => ({
      profileId,
      cpuMillicores: profile.cpuMillicores,
      memoryBytes: profile.memoryBytes,
      milliCu: profile.cu * 1000,
    }));
}

export function planAllowsSize(
  terms: Terms,
  kind: Kind,
  hardware: ServiceHardware,
) {
  const storage = kind === "database" ? terms.postgresql : terms;
  return (
    storage.instanceDataOptionsBytes.includes(hardware.storageBytes) &&
    entitledSizes(terms, kind).some(
      (size) => size.profileId === hardware.profileId,
    )
  );
}

// Billing describes the tier. Placement separately verifies each host.
export function planSizes(terms: Terms) {
  const build = buildProfile(terms.buildProfile);
  if (!build) throw new Error("Unknown build profile");

  return {
    appSizes: entitledSizes(terms, "backend"),
    buildSize: {
      cpuMillicores: build.cpuMillicores,
      memoryBytes: build.memoryBytes,
      milliCu: build.cu * 1000,
    },
  };
}

export function hardwareChoices(
  terms: Terms,
  kind: Kind,
  evidence: unknown,
  hook = false,
) {
  const choices: ServiceHardware[] = [];
  const profiles = reviewedProfiles(evidence);
  const catalogOnly = emptyFleet(evidence);
  const workload =
    kind === "job" ? (hook ? "customer-hook-attempt" : "task-attempt") : kind;
  const storage = kind === "database" ? terms.postgresql : terms;
  for (const size of entitledSizes(terms, kind)) {
    for (const storageBytes of storage.instanceDataOptionsBytes) {
      // An accepted CPU/RAM profile does not establish a different disk size.
      const reports = approvedReports(
        profiles,
        workload,
        size.profileId,
        storageBytes,
      );
      if (
        catalogOnly ||
        reports.some(
          (report) =>
            report.cpuMillicores === size.cpuMillicores &&
            report.memoryBytes === size.memoryBytes,
        )
      ) {
        choices.push({
          catalogVersion: catalog.catalogVersion,
          ...size,
          storageBytes,
        });
      }
    }
  }
  return choices;
}

// A verified endpoint alone says nothing about the steps between it and
// the current writer. Every guest must fit the same retained volume and host.
export type ProfileHost = { hostId: string; bundleDigest: string };

export function postgresSizes(
  plan: string,
  current: ServiceHardware,
  evidence: unknown,
  host: ProfileHost,
) {
  const terms = planTerms(plan);
  const profiles = reviewedProfiles(evidence);
  const sizes = hardwareChoices(terms, "database", evidence).filter(
    (size) =>
      size.storageBytes === current.storageBytes &&
      approvedReports(
        profiles,
        "database",
        size.profileId,
        size.storageBytes,
      ).some(
        (report) =>
          report.measurements?.hostId === host.hostId &&
          report.measurements.bundleDigest === host.bundleDigest &&
          report.cpuMillicores === size.cpuMillicores &&
          report.memoryBytes === size.memoryBytes,
      ),
  );
  if (!sizes.some((size) => isDeepStrictEqual(size, current))) return [];

  const pg = catalog.postgresqlCatalog;
  const ceiling = Math.min(
    terms.postgresql.maxAutoscalingCu,
    pg.maximumAutoscalingCu,
  );
  return sizes.map((hardware) => {
    const cu = hardware.milliCu / 1000;
    const maxima: number[] = [];
    for (const next of pg.fixedCuSizes) {
      if (next <= cu) continue;
      if (
        next > ceiling ||
        next - cu > pg.maximumAutoscalingSpreadCu ||
        !sizes.some((size) => size.milliCu === next * 1000)
      )
        break;
      maxima.push(next);
    }
    return { hardware, cu, maxima };
  });
}
