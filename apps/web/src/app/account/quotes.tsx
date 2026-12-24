"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { useState } from "react";
import Script from "next/script";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";

type Billing = inferRouterOutputs<AppRouter>["account"]["billing"];
type Quote = NonNullable<Billing["quote"]>;

const date = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeStyle: "medium",
  timeZone: "UTC",
});
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
});

function utc(iso: string) {
  return <time dateTime={iso}>{date.format(new Date(iso))} UTC</time>;
}

function computeHours(units: number) {
  // Truncate at four decimal places so a usability limit never rounds up.
  const hours = Math.floor(units / 360_000) / 10_000;
  if (units > 0 && hours === 0) {
    return "<0.0001";
  }
  return hours.toLocaleString("en-GB", { maximumFractionDigits: 4 });
}

function Receipt({ quote }: { quote: Quote }) {
  const { purchase } = quote;
  const charge = rupees.format(quote.immediatePaise / 100);
  return (
    <section
      aria-labelledby="quote-title"
      className="my-3 space-y-1 rounded-lg border bg-card p-4 tabular-nums"
    >
      {purchase.kind === "plan" ? (
        <>
          <h4 id="quote-title" className="font-semibold">
            {purchase.plan} quote
          </h4>
          <p className="text-base font-medium">{charge} now</p>
          <p>
            {computeHours(quote.addedMilliCuMs)} additional CU-hours until{" "}
            {utc(quote.periodEnd)}. No carry-forward.
          </p>
          <p>
            New included total · {computeHours(quote.totalIncludedMilliCuMs)}{" "}
            CU-hours. Usage so far stays on your account.
          </p>
          <p className="pt-2 font-medium">
            Separate consent for{" "}
            {purchase.consent === "replacement"
              ? "replacement renewal"
              : "monthly renewal"}
          </p>
          <p>
            {rupees.format(purchase.monthlyPaise / 100)} per month from{" "}
            {utc(quote.periodEnd)}.
            {purchase.renewalCycles &&
              ` Up to ${purchase.renewalCycles} monthly payments.`}
          </p>
        </>
      ) : (
        <>
          <h4 id="quote-title" className="font-semibold">
            {purchase.cuHours.toLocaleString("en-GB")} CU-hour quote
          </h4>
          <p className="text-base font-medium">{charge} once</p>
          <p>No plan change or renewal. Included hours are used first.</p>
          <p>
            At most {computeHours(purchase.maximumUsableMilliCuMs)} CU-hours
            usable at {purchase.maxActiveCu} CU before {utc(purchase.expiresAt)}
            .
          </p>
          <p>
            {purchase.carryForwardMonths === 0
              ? "No carry-forward"
              : `Carries forward ${purchase.carryForwardMonths} ${purchase.carryForwardMonths === 1 ? "month" : "months"}`}
          </p>
        </>
      )}
      <p className="pt-2 text-muted-foreground">
        Quote · Expires {utc(quote.expiresAt)}
      </p>
      <details className="text-muted-foreground">
        <summary className="cursor-pointer text-primary">Calculation</summary>
        <p>
          Quoted {utc(quote.issuedAt)} on {quote.currentPlan}.
        </p>
        <p>{computeHours(quote.usedMilliCuMs)} CU-hours used at quote time.</p>
        <p>
          {quote.remainingSeconds.toLocaleString("en-GB")} of{" "}
          {quote.periodSeconds.toLocaleString("en-GB")} seconds left.{" "}
          {purchase.kind === "plan" &&
            "Rounded to the nearest paise, halves up."}
        </p>
        {purchase.kind === "plan" && (
          <p>
            Monthly difference ·{" "}
            {rupees.format(
              (purchase.monthlyPaise - purchase.previousMonthlyPaise) / 100,
            )}
          </p>
        )}
        <p>
          Additional compute · {quote.addedMilliCuMs.toLocaleString("en-GB")}{" "}
          milli-CU-milliseconds
        </p>
        <p>
          {quote.version} · {quote.priceVersion} · {quote.catalogVersion}
        </p>
      </details>
    </section>
  );
}

const paymentLabels = {
  granted: "Payment confirmed",
  pending: "Awaiting payment",
  failed: "Payment failed",
  expired: "Order expired",
  authorized: "Waiting for payment confirmation",
  unknown: "Payment status unknown",
  review: "Payment under review",
  disputed: "Dispute under review",
  refunded: "Refund under review",
};

type CheckoutOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: "INR";
  modal: { ondismiss: () => void };
  handler: (reply: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void;
};

declare global {
  interface Window {
    Razorpay?: new (options: CheckoutOptions | RenewalOptions) => {
      open: () => void;
    };
  }
}

type RenewalOptions = {
  key: string;
  subscription_id: string;
  config: {
    display: {
      blocks: { renewal: { name: string; instruments: { method: string }[] } };
      sequence: string[];
      preferences: { show_default_blocks: false };
    };
  };
  modal: CheckoutOptions["modal"];
  handler: (reply: {
    razorpay_subscription_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void;
};

type OrderReply = Parameters<CheckoutOptions["handler"]>[0];
type RenewalReply = Parameters<RenewalOptions["handler"]>[0];

async function confirmCheckout(
  quoteId: string,
  reply: OrderReply | RenewalReply,
) {
  // Send only the signed routing fields. Never forward instrument details.
  const reference =
    "razorpay_subscription_id" in reply
      ? { razorpay_subscription_id: reply.razorpay_subscription_id }
      : { razorpay_order_id: reply.razorpay_order_id };
  try {
    const response = await fetch("/api/payments/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        quoteId,
        ...reference,
        razorpay_payment_id: reply.razorpay_payment_id,
        razorpay_signature: reply.razorpay_signature,
      }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

const renewalLabels = {
  ready: "Authorization needed.",
  replacing:
    "Checking cancellation of your previous renewal. Your current plan is paid.",
  incomplete: "Renewal is not set up.",
  pending: "Authorization incomplete. Your current plan is paid.",
  unknown: "Authorization incomplete. Checking renewal setup.",
  authorized: "Renewal authorized.",
  cancelled: "Renewal cancelled. Your current plan is paid.",
  review: "Renewal needs review. Your current plan is paid.",
};

const chargeLabels = {
  checking: "Checking renewal payment",
  captured: "Renewal payment confirmed",
  waiting: "Checking renewal payment",
  refunding: "Refund pending",
  refunded: "Renewal refunded",
  review: "Renewal payment needs review",
};

function authorizationLabel(renewal: NonNullable<Billing["renewal"]>) {
  if (renewal.state === "ready") return "Authorize Starter renewal";
  if (renewal.state === "pending") return "Resume authorization";
  if (renewal.previousState && renewal.previousState !== "cancelled") {
    return "Replace renewal";
  }
  return renewal.replacement
    ? `Authorize ${renewal.plan} renewal`
    : "Authorize renewal";
}

function MonthlyRenewal({
  renewal,
  refresh,
  script,
}: {
  renewal: NonNullable<Billing["renewal"]>;
  refresh: () => Promise<void>;
  script: "loading" | "failed" | "ready";
}) {
  const trpc = useTRPC();
  const { state, quoteId, available } = renewal;
  const [unconfirmed, setUnconfirmed] = useState(false);
  const check = useMutation(
    trpc.account.checkRenewal.mutationOptions({ onSettled: refresh }),
  );
  const begin = useMutation(
    trpc.account.beginRenewal.mutationOptions({
      onSuccess: ({ key, subscriptionId, methods }) => {
        if (!window.Razorpay) return;
        setUnconfirmed(false);
        new window.Razorpay({
          key,
          subscription_id: subscriptionId,
          config: {
            display: {
              blocks: {
                renewal: {
                  name: "Monthly renewal",
                  instruments: methods.map((method) => ({ method })),
                },
              },
              sequence: ["block.renewal"],
              preferences: { show_default_blocks: false },
            },
          },
          modal: { ondismiss: () => check.mutate({ quoteId }) },
          handler: async (reply: RenewalReply) => {
            const confirmed = await confirmCheckout(quoteId, reply);
            setUnconfirmed(!confirmed);
            await refresh();
          },
        }).open();
      },
      onSettled: refresh,
    }),
  );
  const [changing, setChanging] = useState(false);
  const schedule = useMutation(
    trpc.account.schedulePlanChange.mutationOptions({ onSettled: refresh }),
  );
  const { cancelKey, downgrade } = renewal;
  const free = renewal.plan === "Free";
  const canOpen =
    available &&
    (state === "incomplete" || state === "pending" || state === "ready");
  const canCheck =
    state === "replacing" ||
    (available && ["pending", "unknown", "authorized"].includes(state));
  const busy = check.isPending || begin.isPending || schedule.isPending;
  return (
    <section
      aria-labelledby="renewal-title"
      className="mb-3 space-y-1 border-b pb-3 tabular-nums"
    >
      <h4 id="renewal-title" className="font-semibold">
        Monthly renewal
      </h4>
      <p>
        {renewal.currentPlan} until {utc(renewal.startsAt)}.
      </p>
      {renewal.plan !== renewal.currentPlan && (
        <p className="font-medium">
          {renewal.plan} from {utc(renewal.startsAt)}
          {!free && " with confirmed payment"}.
        </p>
      )}
      <p role="status">
        {state === "incomplete" && renewal.previousState
          ? `${renewal.plan} renewal needs authorization.`
          : renewalLabels[state]}
      </p>
      {renewal.previousState === "cancelled" && (
        <p>{renewal.previousPlan} renewal stopped.</p>
      )}
      {state === "review" && renewal.previousState === "review" && (
        <p>
          {renewal.previousPlan} may still renew. Check with support before
          trying again.
        </p>
      )}
      {state === "incomplete" &&
        renewal.previousState &&
        renewal.previousState !== "cancelled" && (
          <p>
            {renewal.previousPlan} may still renew. Replacing it stops that
            renewal first, even if you leave before authorizing {renewal.plan}.
          </p>
        )}
      {!free && (
        <>
          <p>
            {renewal.replacement && `${renewal.plan} · `}
            {rupees.format(renewal.monthlyPaise / 100)} per month from{" "}
            {utc(renewal.startsAt)}.
          </p>
          <p className="text-muted-foreground">
            {renewal.monthlyCuHours.toLocaleString("en-GB")} CU-hours per month.
            {renewal.cycles && ` Up to ${renewal.cycles} monthly payments.`}
          </p>
          {!available && state !== "authorized" && (
            <p>Renewal setup unavailable.</p>
          )}
        </>
      )}
      {state === "replacing" && (
        <p>
          The previous renewal may still collect until cancellation is
          confirmed.
        </p>
      )}
      {canOpen && script === "failed" && (
        <p role="alert">
          Reload to authorize renewal. Your current plan is paid.
        </p>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        {canOpen && (
          <Button
            size="sm"
            disabled={script !== "ready" || busy}
            onClick={() => begin.mutate({ quoteId })}
          >
            {authorizationLabel(renewal)}
          </Button>
        )}
        {canCheck && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setUnconfirmed(false);
              begin.reset();
              check.mutate({ quoteId });
            }}
          >
            Check renewal
          </Button>
        )}
      </div>
      {cancelKey && (
        <>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={changing}
            disabled={busy}
            onClick={() => setChanging(!changing)}
          >
            Change next plan
          </Button>
          {changing && (
            <div className="mt-2 space-y-2 rounded-lg border bg-card p-3">
              <p>
                Keep {renewal.currentPlan} until {utc(renewal.startsAt)}.
                Changing plans stops the existing renewal first. Services that
                no longer fit will pause. Your data stays in place.
              </p>
              {downgrade && (
                <>
                  <p>
                    Starter · {rupees.format(downgrade.amount / 100)} per month
                    for up to {downgrade.cycles} payments. Authorize separately
                    before the reset.
                  </p>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => schedule.mutate({ offerKey: downgrade.key })}
                  >
                    Schedule Starter
                  </Button>
                </>
              )}
              <p>Free · No monthly charge.</p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => schedule.mutate({ offerKey: cancelKey })}
              >
                Cancel renewal
              </Button>
              {schedule.isError && (
                <p role="alert">Check your renewal before trying again.</p>
              )}
            </div>
          )}
        </>
      )}
      {(canOpen || canCheck) &&
        state !== "authorized" &&
        (begin.isError || check.isError || unconfirmed) && (
          <p role="alert">
            We couldn’t confirm renewal. Your current plan is paid.
          </p>
        )}
    </section>
  );
}

function BillingStatus({ billing }: { billing: Billing }) {
  const { payment, renewal, quote, lastChange, renewalCharges } = billing;
  const issue = renewalCharges[0];
  const pending = payment && !["granted", "expired"].includes(payment.state);
  const changing =
    lastChange && ["review", "replacing"].includes(lastChange.state);
  if (!pending && !renewal && !quote && !issue && !changing) {
    return null;
  }

  return (
    <div
      role="status"
      className="mt-4 space-y-1 rounded-xl bg-muted px-4 py-3 text-sm"
    >
      {pending && (
        <p className="font-semibold">{paymentLabels[payment.state]}</p>
      )}
      {issue && (
        <p>
          {chargeLabels[issue.state]} · {rupees.format(issue.amount / 100)}
        </p>
      )}
      {changing && (
        <p>
          {lastChange.state === "review"
            ? "Renewal needs review."
            : "Cancellation still pending."}
        </p>
      )}
      {renewal && (
        <>
          <p className="font-semibold">
            {renewal.state === "ready" ||
            (renewal.state === "incomplete" && renewal.previousState)
              ? `${renewal.plan} renewal needs authorization.`
              : renewalLabels[renewal.state]}
          </p>
          <p>
            {renewal.plan === "Free" && renewal.state === "cancelled"
              ? "Free from "
              : "Paid until "}
            {utc(renewal.startsAt)}.
          </p>
          {renewal.state === "authorized" && (
            <p>
              Next · {renewal.plan} at{" "}
              {rupees.format(renewal.monthlyPaise / 100)} per month.
            </p>
          )}
          {renewal.previousState && renewal.previousState !== "cancelled" && (
            <p>{renewal.previousPlan} may still renew.</p>
          )}
        </>
      )}
      {quote && quote.id !== payment?.quoteId && (
        <p>
          Quote · {rupees.format(quote.immediatePaise / 100)} · Expires{" "}
          {utc(quote.expiresAt)}
        </p>
      )}
      {(pending ||
        changing ||
        issue ||
        (renewal &&
          ["ready", "incomplete", "pending", "unknown", "review"].includes(
            renewal.state,
          ))) && (
        <p className="text-muted-foreground">
          Open Billing to review the next step.
        </p>
      )}
    </div>
  );
}

export function Quotes({ expanded }: { expanded: boolean }) {
  const trpc = useTRPC();
  const billing = useQuery(
    trpc.account.billing.queryOptions(undefined, {
      retry: false,
      gcTime: 0,
      staleTime: 0,
      refetchInterval: ({ state }) => {
        if (
          state.data?.payment &&
          ["pending", "unknown", "authorized"].includes(
            state.data.payment.state,
          )
        )
          return 2500;
        if (
          state.data?.awaitingReset ||
          state.data?.lastChange?.state === "replacing" ||
          state.data?.renewalCharges.some(
            (charge) =>
              charge.state === "refunding" || charge.state === "waiting",
          )
        ) {
          return 5000;
        }
        const current = state.data?.quote;
        const renewal = state.data?.renewal;
        const interval =
          renewal && ["pending", "unknown", "replacing"].includes(renewal.state)
            ? 5000
            : 15000;
        if (current) return Math.min(current.validForMs, interval);
        return interval;
      },
    }),
  );
  const review = useMutation(
    trpc.account.createQuote.mutationOptions({
      onSettled: async () => {
        await billing.refetch();
      },
    }),
  );
  const client = useQueryClient();
  async function refresh() {
    await Promise.all([
      billing.refetch(),
      client.invalidateQueries({ queryKey: trpc.account.plan.queryKey() }),
    ]);
  }
  const check = useMutation(
    trpc.account.checkPayment.mutationOptions({ onSettled: refresh }),
  );
  const [script, setScript] = useState<"loading" | "ready" | "failed">(
    "loading",
  );
  const [unavailableQuoteId, setUnavailableQuoteId] = useState<string>();
  const checkout = useMutation(
    trpc.account.checkout.mutationOptions({
      onSuccess: ({ key, orderId, amount }, { quoteId }) => {
        if (!window.Razorpay) return;
        new window.Razorpay({
          key,
          amount,
          order_id: orderId,
          currency: "INR",
          handler: async (reply: OrderReply) => {
            const confirmed = await confirmCheckout(quoteId, reply);
            setUnavailableQuoteId(confirmed ? undefined : quoteId);
            await refresh();
          },
          modal: { ondismiss: () => void billing.refetch() },
        }).open();
      },
      onSettled: () => billing.refetch(),
    }),
  );
  const [selected, setSelected] = useState("");
  if (billing.isPending) {
    return expanded ? <p role="status">Checking offers…</p> : null;
  }
  if (billing.isError) {
    return (
      <div className="mt-3 space-y-2">
        <p role="alert">
          Quotes are unavailable. Check billing status before paying.
        </p>
        <Button size="sm" variant="outline" onClick={() => billing.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  // The overview reads persisted status only. Load Checkout and show consent
  // controls only after the owner opens Billing.
  if (!expanded) {
    return <BillingStatus billing={billing.data} />;
  }

  const { offers, checkoutReason, quote, payment, renewal, lastChange } =
    billing.data;
  const selection =
    offers.find((offer) => offer.offerKey === (selected || quote?.offerKey)) ??
    offers[0];
  const canCheckPayment =
    payment &&
    !checkoutReason &&
    !["granted", "expired"].includes(payment.state);
  // The persisted order takes precedence over errors from an earlier request.
  const canCheckout =
    quote &&
    quote.offerKey === selection?.offerKey &&
    (payment?.quoteId !== quote.id ||
      payment.state === "pending" ||
      payment.state === "failed");
  const needsScript =
    !checkoutReason &&
    ((canCheckout && quote.immediatePaise >= 100) ||
      (renewal?.available &&
        ["incomplete", "pending", "ready"].includes(renewal.state)));
  return (
    <div className="mt-2">
      {needsScript && (
        <Script
          src="https://checkout.razorpay.com/v1/checkout.js"
          onReady={() => setScript("ready")}
          onError={() => setScript("failed")}
        />
      )}
      {payment && (
        <div className="mb-3 space-y-1 border-y py-3">
          <p className="font-medium" role="status">
            {paymentLabels[payment.state]}
          </p>
          <p className="text-muted-foreground">
            {rupees.format(payment.terms.immediatePaise / 100)} ·{" "}
            {payment.terms.purchase.kind === "plan"
              ? payment.terms.purchase.plan + " plan"
              : payment.terms.purchase.cuHours.toLocaleString("en-GB") +
                " CU-hours"}
          </p>
          {payment.state === "granted" &&
            payment.terms.purchase.kind === "plan" && (
              <p>
                {computeHours(payment.terms.totalIncludedMilliCuMs)} included
                CU-hours until {utc(payment.terms.periodEnd)}.
              </p>
            )}
          {["unknown", "authorized", "review", "disputed", "refunded"].includes(
            payment.state,
          ) && <p>Don’t pay again while this is being checked.</p>}
          {canCheckPayment && (
            <Button
              size="sm"
              variant="outline"
              disabled={check.isPending}
              onClick={() => check.mutate({ quoteId: payment.quoteId })}
            >
              Check payment
            </Button>
          )}
          {canCheckPayment &&
            check.isError &&
            check.variables.quoteId === payment.quoteId && (
              <p role="alert">Payment check unavailable. Try again shortly.</p>
            )}
        </div>
      )}
      {renewal && (
        <MonthlyRenewal
          key={renewal.quoteId}
          renewal={renewal}
          refresh={refresh}
          script={script}
        />
      )}
      {lastChange && (
        <p role="status" className="mb-3">
          {lastChange.state === "replacing"
            ? "Cancellation still pending for "
            : lastChange.state === "review"
              ? "Renewal needs review for "
              : lastChange.state === "cancelled"
                ? "Renewal cancelled for "
                : "Starter requested for "}
          {utc(lastChange.startsOn + "T00:00:00Z")}.
          {lastChange.state === "replacing" &&
            " The previous renewal may still collect."}
        </p>
      )}
      {billing.data.renewalCharges.length > 0 && (
        <ul
          aria-label="Renewal payments"
          className="mb-3 divide-y border-b tabular-nums"
        >
          {billing.data.renewalCharges.map(
            ({ state, amount, period }, index) => (
              <li key={index} className="py-2">
                <p role="status" className="font-medium">
                  {chargeLabels[state]} · {rupees.format(amount / 100)}
                </p>
                {period && (
                  <p className="text-muted-foreground">
                    From {utc(period + "T00:00:00Z")}
                  </p>
                )}
              </li>
            ),
          )}
        </ul>
      )}
      {billing.data.previousPayments.length > 0 && (
        <details className="mb-3">
          <summary className="cursor-pointer text-primary">
            Recent payments
          </summary>
          <ul className="divide-y">
            {billing.data.previousPayments.map((entry) => (
              <li key={entry.quoteId} className="py-2">
                <p>
                  {paymentLabels[entry.state]} ·{" "}
                  {rupees.format(entry.terms.immediatePaise / 100)}
                </p>
                <p className="text-muted-foreground">
                  {utc(entry.issuedAt.toISOString())}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {selection && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            Quote for
            <select
              className="h-9 rounded-lg border bg-background px-2"
              value={selection.offerKey}
              onChange={(event) => setSelected(event.target.value)}
            >
              {offers.map(({ label, offerKey }) => (
                <option value={offerKey} key={offerKey}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={review.isPending}
            onClick={() => review.mutate({ offerKey: selection.offerKey })}
          >
            Review quote
          </Button>
        </div>
      )}
      {review.isError && (
        <p role="alert" className="mt-2">
          {review.error.data?.code === "CONFLICT"
            ? "Offers changed. Review the new terms."
            : "Check the latest quote before trying again."}
        </p>
      )}
      {billing.data.expired && (
        <p role="status" className="mt-3">
          Quote expired. Review a new quote for current terms.
        </p>
      )}
      {billing.data.awaitingReset && (
        <p role="status">Waiting for the new month’s allowance.</p>
      )}
      {billing.data.stale && (
        <p role="status" className="mt-3">
          Terms changed. Review a new quote.
        </p>
      )}
      {quote && quote.offerKey === selection?.offerKey && (
        <Receipt quote={quote} />
      )}
      {checkoutReason ? (
        <>
          <p className="mt-2 text-muted-foreground">{checkoutReason}</p>
          <Button disabled size="sm" className="mt-3">
            Checkout
          </Button>
        </>
      ) : (
        canCheckout &&
        (quote.immediatePaise < 100 ? (
          <p>Below the ₹1 payment minimum.</p>
        ) : (
          <>
            <Button
              size="sm"
              className="mt-3"
              disabled={
                script !== "ready" ||
                checkout.isPending ||
                review.isPending ||
                check.isPending
              }
              onClick={() => checkout.mutate({ quoteId: quote.id })}
            >
              {payment?.quoteId === quote.id ? "Resume checkout" : "Checkout"}
            </Button>
          </>
        ))
      )}
      {!checkoutReason &&
        canCheckout &&
        ((checkout.isError && checkout.variables.quoteId === quote.id) ||
          script === "failed" ||
          unavailableQuoteId === quote.id) && (
          <p role="alert">
            Checkout unavailable. Check payment status before trying again.
          </p>
        )}
    </div>
  );
}
