import "server-only";
import { planTerms } from "./platform-catalog";

export function backupPolicy(
  plan: string,
  now: number,
  usage: { bytes: number; snapshots: number },
) {
  const terms = planTerms(plan);
  const limit = terms.maxBackupObjectBytes;
  const slots = terms.postgresql.maxManualSnapshots;
  const interval = terms.backupIntervalSeconds * 1000;
  return {
    limit,
    slots,
    interval,
    days: terms.backupRetentionDays,
    expiresAt: now + terms.backupRetentionDays * 86_400_000,
    canSnapshot: usage.snapshots < slots && usage.bytes < limit,
    canStore(bytes: number) {
      return (
        Number.isSafeInteger(bytes) && bytes > 0 && usage.bytes <= limit - bytes
      );
    },
    due(last: number | undefined) {
      return last === undefined || now - last >= interval;
    },
    canExpire(
      point: { expiresAt: number; pinned: boolean },
      verifiedReplacement: boolean,
    ) {
      return verifiedReplacement && !point.pinned && point.expiresAt <= now;
    },
  };
}
