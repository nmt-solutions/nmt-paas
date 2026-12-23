import "server-only";
import { isDeepStrictEqual } from "node:util";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ServiceHardware, ProjectServices } from "@repo/database/schema";
import { catalog, planTerms } from "./platform-catalog";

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
    }),
  ),
});
const decodeEvidence = Schema.decodeUnknownOption(Evidence, {
  onExcessProperty: "error",
});

type Kind = typeof ProjectServices.$inferSelect.kind;
type Terms = ReturnType<typeof planTerms>;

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
