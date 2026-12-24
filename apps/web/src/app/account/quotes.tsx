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
    Razorpay?: new (options: CheckoutOptions) => { open: () => void };
  }
}

export function Quotes() {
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
        if (state.data?.awaitingReset) {
          return 5000;
        }
        const current = state.data?.quote;
        return current ? Math.min(current.validForMs, 15_000) : false;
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
  const [ready, setReady] = useState(false);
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
          handler: async (reply) => {
            try {
              const response = await fetch("/api/payments/checkout", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  quoteId,
                  razorpay_order_id: reply.razorpay_order_id,
                  razorpay_payment_id: reply.razorpay_payment_id,
                  razorpay_signature: reply.razorpay_signature,
                }),
              });
              setUnavailableQuoteId(response.ok ? undefined : quoteId);
            } catch {
              setUnavailableQuoteId(quoteId);
            }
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
    return <p role="status">Checking offers…</p>;
  }
  if (billing.isError) {
    return (
      <p role="alert">Quotes are unavailable. Refresh Account to try again.</p>
    );
  }
  const { offers, checkoutReason, quote, payment } = billing.data;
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
  return (
    <div className="mt-2">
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
              <p>Renewal is not set up.</p>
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
      {review.isError && <p role="alert">{review.error.message}</p>}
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
            <Script
              src="https://checkout.razorpay.com/v1/checkout.js"
              onReady={() => setReady(true)}
              onError={() => setUnavailableQuoteId(quote.id)}
            />
            <Button
              size="sm"
              className="mt-3"
              disabled={
                !ready ||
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
          unavailableQuoteId === quote.id) && (
          <p role="alert">
            Checkout unavailable. Check payment status before trying again.
          </p>
        )}
    </div>
  );
}
