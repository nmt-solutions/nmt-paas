import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ServiceHardware, ProjectServices } from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";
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

type Kind = typeof ProjectServices.$inferSelect.kind;
type Terms = ReturnType<typeof planTerms>;

function buildProfile(profileId: string) {
  return Object.entries(catalog.buildProfiles).find(
    ([id]) => id === profileId,
  )?.[1];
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
  const decoded = decodeEvidence(evidence);
  if (
    Option.isNone(decoded) ||
    !isDeepStrictEqual(decoded.value.runtime, catalog.runtime)
  )
    return;
  const profileId = workload === "build" ? terms.buildProfile : "maintenance";
  const reports = decoded.value.profiles.filter(
    (item) => item.workload === workload && item.profileId === profileId,
  );
  const [report] = reports;
  if (
    !report ||
    reports.length !== 1 ||
    report.status !== "VALIDATED" ||
    !report.passed.includes("P02") ||
    !report.passed.includes("P03")
  )
    return;
  const { cpuMillicores, memoryBytes, storageBytes } = report;
  if (cpuMillicores <= 0 || memoryBytes <= 0 || storageBytes <= 0) return;
  let milliCu = 0;
  if (workload === "build") {
    const build = buildProfile(profileId);
    if (
      !build ||
      !report.passed.includes("P05") ||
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

// Billing describes the tier. Only hardwareChoices checks which sizes
// have been verified for a particular workload on the host.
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
  const decoded = decodeEvidence(evidence);
  if (
    Option.isNone(decoded) ||
    !isDeepStrictEqual(decoded.value.runtime, catalog.runtime)
  ) {
    return choices;
  }

  const workload =
    kind === "job" ? (hook ? "customer-hook-attempt" : "task-attempt") : kind;
  const required = ["P02", "P03"];
  if (kind !== "job") {
    required.push("P07");
  }
  if (kind === "database") {
    required.push("P08", "P09");
  }

  const storage = kind === "database" ? terms.postgresql : terms;
  for (const size of entitledSizes(terms, kind)) {
    for (const storageBytes of storage.instanceDataOptionsBytes) {
      // An accepted CPU/RAM profile does not establish a different disk size.
      const reports = decoded.value.profiles.filter(
        (item) =>
          item.workload === workload &&
          item.profileId === size.profileId &&
          item.storageBytes === storageBytes,
      );
      const [report] = reports;
      if (
        reports.length === 1 &&
        report?.status === "VALIDATED" &&
        (kind !== "database" || report.measurements) &&
        report.cpuMillicores === size.cpuMillicores &&
        report.memoryBytes === size.memoryBytes &&
        required.every((id) => report.passed.includes(id))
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
export function postgresSizes(
  plan: string,
  current: ServiceHardware,
  evidence: unknown,
) {
  const terms = planTerms(plan);
  const profiles = Option.getOrUndefined(decodeEvidence(evidence))?.profiles;
  const measurements = (size: ServiceHardware) =>
    profiles?.find(
      (entry) =>
        entry.workload === "database" &&
        entry.profileId === size.profileId &&
        entry.storageBytes === current.storageBytes,
    )?.measurements;
  const host = measurements(current);
  if (!host) return [];
  const sizes = hardwareChoices(terms, "database", evidence).filter((size) => {
    const sample = measurements(size);
    return (
      size.storageBytes === current.storageBytes &&
      sample?.hostId === host.hostId &&
      sample.bundleDigest === host.bundleDigest
    );
  });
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
