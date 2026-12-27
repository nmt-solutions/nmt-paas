import "server-only";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database, type Transaction } from "@repo/database";
import { effectivePlan } from "@repo/database/access-layer/effective-plan";
import { eq, sql } from "@repo/database/drizzle-orm";
import { UserAccounts } from "@repo/database/schema";
import { currentMonth, lockGrant } from "./account";
import { planTerms } from "./plan-terms";

const timestamps = Schema.decodeUnknownSync(Schema.Array(Schema.Int));

// Call only with a verified principal. All console sessions, credentials
// and replicas serialize on the same account, regardless of project.
export async function reserveManagement(tx: Transaction, ownerId: string) {
  const owner = eq(UserAccounts.ownerId, ownerId);
  // A session can survive a failed first grant. If this request creates
  // the account, its initial allowance must commit or roll back with it.
  const [created] = await tx
    .insert(UserAccounts)
    .values({ ownerId, plan: "Free" })
    .onConflictDoNothing()
    .returning({ ownerId: UserAccounts.ownerId });
  if (created) {
    const month = await currentMonth(tx, ownerId);
    await lockGrant(tx, ownerId, month, planTerms("Free").monthlyCuHours);
  }

  const [account] = await tx
    .select({ window: UserAccounts.managementWindow })
    .from(UserAccounts)
    .where(owner)
    .for("update");
  if (!account) throw new Error("Account unavailable");

  // Sample the database clock after the lock wait, including grace expiry.
  const [current] = await tx
    .select({
      plan: effectivePlan,
      now: sql<number>`floor(extract(epoch from clock_timestamp()) * 1000)`.mapWith(
        Number,
      ),
    })
    .from(UserAccounts)
    .where(owner);
  if (!current) throw new Error("Account unavailable");
  const { now, plan } = current;
  const limit = planTerms(plan).managementRequestsPerMinute;
  const recent = timestamps(account.window).filter(
    (time) => time > now - 60000,
  );
  const excess = recent.length + 1 - limit;
  if (excess > 0) {
    const availableAt = (recent[excess - 1] ?? now) + 60000;
    return Math.ceil((availableAt - now) / 1000);
  }
  // The window can contain at most one minute of the largest plan.
  recent.push(now);
  await tx.update(UserAccounts).set({ managementWindow: recent }).where(owner);
  return 0;
}

export const rateMessage = "Too many management requests. Try again shortly.";

export class ManagementLimited extends Schema.TaggedError<ManagementLimited>()(
  "ManagementLimited",
  { seconds: Schema.Int },
) {}

export function rateResponse(seconds: number) {
  return Response.json(
    { message: rateMessage },
    {
      status: 429,
      headers: {
        "Cache-Control": "private, no-store",
        "Retry-After": String(seconds),
      },
    },
  );
}

// Commit the debit independently of the requested action. A rejected
// mutation must not refund admission or hold a lock across network I/O.
export const managementLimit = Effect.fn("managementLimit")(function* (
  ownerId: string,
) {
  return yield* Effect.tryPromise(() =>
    database.transaction((tx) => reserveManagement(tx, ownerId)),
  ).pipe(
    Effect.match({
      onSuccess: (seconds) => (seconds ? rateResponse(seconds) : undefined),
      onFailure: () => new Response(null, { status: 503 }),
    }),
  );
});
