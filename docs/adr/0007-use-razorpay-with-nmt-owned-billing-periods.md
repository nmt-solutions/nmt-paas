# Use Razorpay with NMT-owned billing periods and entitlements

For the India/INR merchant, select Razorpay Orders for immediate prorated
payments and compute extensions, plus fixed monthly Subscriptions for
renewals. NMT owns UTC periods, proration, usage, and entitlement state;
restricted Indian plan changes use a separate payment and newly
authorized replacement renewal mandate rather than assumed native
in-place subscription updates.

Use 48 hours of renewal-only grace for a previously verified paid period
with an authorized uncancelled renewal intent. Preserve the previous
tier's limits and record provisional included allowance and consumed
usage once; verified capture settles that grant instead of adding it
again. Initial purchases, upgrades, extensions, revocations, disputes,
and plan expansion do not receive this grace. Expiry falls back to
eligible entitlements using the same usage ledger while retaining data.

The [selected workflow](../platform-runtime-and-limits.md#6-concrete-indiainr-payment-flow)
states consent, handoff, duplicate-payment, and grace rules. Official
[domestic-card update restrictions](https://razorpay.com/docs/payments/subscriptions/update)
and [UPI update/timing constraints](https://razorpay.com/docs/payments/subscriptions/faqs)
motivate this integration. Real merchant approval, methods, capture,
mandate replacement, proration, and renewal behavior remain launch
validation requirements.
