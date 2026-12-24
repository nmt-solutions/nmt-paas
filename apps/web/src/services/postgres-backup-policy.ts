import "server-only";
import type { PostgresBackups } from "@repo/database/schema";
import { minimumArchiveBytes } from "./backup-objects";
import { planTerms } from "./platform-catalog";

type RetainedPoint = Pick<
  typeof PostgresBackups.$inferSelect,
  "id" | "state" | "createdAt" | "expiresAt" | "pinned"
>;

export function backupPolicy(
  plan: string,
  now: number,
  usage: { bytes: number; snapshots: number },
) {
  const terms = planTerms(plan);
  const limit = terms.maxBackupObjectBytes;
  const slots = terms.postgresql.maxManualSnapshots;
  const interval = terms.backupIntervalSeconds * 1000;
  const canCapture = usage.bytes <= limit - minimumArchiveBytes;

  function canExpire(
    point: Pick<RetainedPoint, "expiresAt" | "pinned">,
    verifiedReplacement: boolean,
  ) {
    return verifiedReplacement && !point.pinned && point.expiresAt <= now;
  }

  return {
    limit,
    slots,
    interval,
    days: terms.backupRetentionDays,
    expiresAt: now + terms.backupRetentionDays * 86_400_000,
    canCapture,
    canSnapshot: usage.snapshots < slots && canCapture,
    canStore(bytes: number) {
      return (
        Number.isSafeInteger(bytes) && bytes > 0 && usage.bytes <= limit - bytes
      );
    },
    due(last: number | undefined) {
      return last === undefined || now - last >= interval;
    },
    canExpire,
    recheckForExpiry(points: readonly RetainedPoint[]) {
      // Inventory is newest first for a single volume. An earlier check
      // selects a candidate, but only a fresh read can authorize deletion.
      // A full account may have only expired points left after a long
      // suspension. Keep the newest readable one until a new upload fits.
      const newer = points.find(
        (point) =>
          point.state === "verified" && (point.expiresAt > now || !canCapture),
      );
      if (!newer) return;
      const expired = points.some(
        (point) =>
          (point.state === "verified" || point.state === "unavailable") &&
          canExpire(point, point.createdAt < newer.createdAt),
      );
      if (expired) return newer.id;
    },
  };
}
