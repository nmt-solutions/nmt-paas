import "server-only";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, sql } from "@repo/database/drizzle-orm";
import {
  ComputeExtensions as extensions,
  MonthlyComputeGrants as grants,
  UserAccounts as accounts,
} from "@repo/database/schema";
import settings from "../config/compute-extensions.json";
import {
  AccountUnavailable,
  currentMonth,
  lockAccountPlan,
  lockGrant,
} from "./account";
import { catalog, planTerms } from "./platform-catalog";

export const CarryForwardMonths = Context.Reference<number>(
  "web/CarryForwardMonths",
  {
    defaultValue: () => settings.carryForwardMonths,
  },
);

const purchase = Schema.Struct({
  ownerId: Schema.NonEmptyString,
  purchaseId: Schema.String.check(Schema.isUUID()),
  monthStart: Schema.String,
  cuHours: Schema.Literals(catalog.providers.billing.extensionPackCuHours),
});
export const ExtensionMonths = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
);

const upgrade = Schema.Struct({
  ownerId: Schema.NonEmptyString,
  monthStart: Schema.String,
  plan: Schema.Literals(["Starter", "Pro"]),
  includedMilliCuMs: Schema.Int.check(Schema.isGreaterThan(0)),
});

// The verified entitlement supplies the prorated period total. Applying
// that absolute amount twice must never mint a second increment.
export const applyVerifiedComputeUpgrade = Effect.fn(
  "applyVerifiedComputeUpgrade",
)(function* (input: typeof upgrade.Type) {
  const { ownerId, monthStart, plan, includedMilliCuMs } =
    yield* Schema.decodeUnknownEffect(upgrade)(input, {
      onExcessProperty: "error",
    });
  yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const account = await lockAccountPlan(tx, ownerId);
        if ((await currentMonth(tx, ownerId)) !== monthStart)
          throw new AccountUnavailable();
        const grant = await lockGrant(
          tx,
          ownerId,
          monthStart,
          account.terms.monthlyCuHours,
        );
        if (account.plan === plan && grant.included === includedMilliCuMs)
          return;
        const target = planTerms(plan).monthlyCuHours;
        if (
          target <= account.terms.monthlyCuHours ||
          includedMilliCuMs < grant.included ||
          includedMilliCuMs >
            target * catalog.units.oneCuHourInMilliCuMilliseconds
        )
          throw new AccountUnavailable();
        await tx
          .update(accounts)
          .set({ plan })
          .where(eq(accounts.ownerId, ownerId));
        await tx
          .update(grants)
          .set({ includedMilliCuMs })
          .where(
            and(eq(grants.ownerId, ownerId), eq(grants.monthStart, monthStart)),
          );
      }),
    catch: () => new AccountUnavailable(),
  });
});

// Only the server's verified entitlement source may call this adapter.
// No console, callback or checkout input authorizes a purchase.
export const applyVerifiedComputePurchase = Effect.fn(
  "applyVerifiedComputePurchase",
)(function* (input: typeof purchase.Type) {
  const { ownerId, purchaseId, monthStart, cuHours } =
    yield* Schema.decodeUnknownEffect(purchase)(input, {
      onExcessProperty: "error",
    });
  const grantedMilliCuMs =
    cuHours * catalog.units.oneCuHourInMilliCuMilliseconds;
  const policy = yield* CarryForwardMonths;

  yield* Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { terms } = await lockAccountPlan(tx, ownerId);
        const [saved] = await tx
          .select()
          .from(extensions)
          .where(eq(extensions.purchaseId, purchaseId));
        if (saved) {
          if (
            saved.ownerId !== ownerId ||
            saved.monthStart !== monthStart ||
            saved.grantedMilliCuMs !== grantedMilliCuMs
          )
            throw new AccountUnavailable();
          return;
        }
        if ((await currentMonth(tx, ownerId)) !== monthStart)
          throw new AccountUnavailable();
        const grant = await lockGrant(
          tx,
          ownerId,
          monthStart,
          terms.monthlyCuHours,
        );
        const carryForwardMonths =
          Schema.decodeUnknownSync(ExtensionMonths)(policy);
        const end = DateTime.add(DateTime.makeUnsafe(monthStart), {
          months: 1 + carryForwardMonths,
        });
        await tx.insert(extensions).values({
          ownerId,
          purchaseId,
          monthStart,
          grantedMilliCuMs,
          carryForwardMonths,
          expiresOn: DateTime.formatIsoDateUtc(end),
          catalogVersion: catalog.catalogVersion,
        });
        // Only the first return to positive compute skips the missed minute.
        if (grant.remaining === 0) {
          await tx
            .update(grants)
            .set({ restoredAt: sql`"scheduleTime"()` })
            .where(
              and(
                eq(grants.ownerId, ownerId),
                eq(grants.monthStart, monthStart),
              ),
            );
        }
      }),
    catch: () => new AccountUnavailable(),
  });
});
