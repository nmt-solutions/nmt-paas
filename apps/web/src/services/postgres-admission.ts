import "server-only";
import * as Context from "effect/Context";
import type { Execution } from "@repo/database/schema";
import activation from "../config/activation.json";
import review from "../config/postgresql.json";
import backups from "../config/postgres-backups.json";
import { catalog } from "./platform-catalog";

const required = [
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

export function approvedPostgres(settings: {
  enabled: boolean;
  image: string;
  passed: readonly string[];
}) {
  return (
    settings.enabled &&
    catalog.runtime.postgresql === "18.6" &&
    /^sha256:(?!0{64})[a-f0-9]{64}$/.test(settings.image) &&
    required.every((gate) => settings.passed.includes(gate))
  );
}

export const postgresEnabled =
  activation.publicWorkloads && approvedPostgres(review);

export const postgresBackupsEnabled =
  postgresEnabled &&
  backups.enabled &&
  review.passed.some((gate) => gate === "P10");

// Both the gateway and the locked successor claim need the same evidence.
// A reason alone cannot prove that a writer detached or relinquished its hold.
export function confirmedIdleStop(run: Execution) {
  return (
    run.postgresStopReason === "idle" &&
    run.state === "stopped" &&
    run.stage === "ready" &&
    !!run.stopRequested &&
    !run.pending &&
    !run.recoveryOperator &&
    !run.automaticStopAt &&
    !!run.confirmedAt &&
    run.runningMs !== undefined &&
    !!run.cleanupReceipt &&
    run.volumeId === run.retainedVolumeId &&
    !!run.postgresReady &&
    !!run.postgresQuota &&
    run.postgresStorage?.pressure === "normal"
  );
}

export const PostgresAdmission = Context.Reference<{
  image: string;
  backups?: boolean;
} | null>("web/services/PostgresAdmission", {
  defaultValue: () =>
    postgresEnabled
      ? { image: review.image, backups: postgresBackupsEnabled }
      : null,
});
