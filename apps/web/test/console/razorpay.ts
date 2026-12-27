import { createServer } from "node:http";
import { once } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import { quotePrices } from "./quote-prices";

const paymentSettings = {
  ...quotePrices,
  rateCard: { ...quotePrices.rateCard, renewalCycles: 12 },
  merchantApproved: true,
  checkout: { mode: "test", merchantId: "acc_Disposable", verified: true },
};

type Order = {
  id: string;
  entity: string;
  amount: number;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
  status: string;
  amount_paid: number;
  amount_due: number;
  created_at: number;
};

type Payment = {
  entity: "payment";
  invoice_id?: string;
  id: string;
  order_id: string;
  status: string;
  amount: number;
  currency: string;
  amount_refunded: number;
  refund_status: string | null;
  captured: boolean;
  created_at: number;
};

type Subscription = {
  id: string;
  entity: "subscription";
  paid_count: number;
  plan_id: string;
  notes: Record<string, string>;
  status: string;
  payment_method?: string;
  total_count: number;
  quantity: number;
  start_at: number;
  expire_by: number;
  customer_notify: boolean;
  created_at: number;
};

export async function razorpayFixture() {
  const key = "rzp_test_" + randomBytes(10).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const webhook = randomBytes(32).toString("hex");
  const faults: {
    loseCreate: boolean;
    loseCancellation?: boolean;
    dropCancellation?: boolean;
    unavailablePayment?: string;
    loseRefund?: boolean;
    offline: boolean;
    unexpectedAuthorization?: boolean;
    beforeReply?: () => Promise<void>;
    beforePaymentList?: () => Promise<void>;
  } = { loseCreate: false, offline: false };
  const orders: Order[] = [];
  const payments: Payment[] = [];
  const subscriptions: Subscription[] = [];
  const cancellations: string[] = [];
  const invoices: {
    entity: "invoice";
    subscription_id: string;
    billing_start: number;
    id: string;
    status: "paid";
    currency: "INR";
    amount: number;
    amount_paid: number;
    order_id: string;
    payment_id: string;
  }[] = [];
  const refunds: {
    id: string;
    payment_id: string;
    amount: number;
    currency: "INR";
    entity: "refund";
    receipt: string;
    status: string;
  }[] = [];
  const refundRequests: string[] = [];
  const plans = Object.values(quotePrices.rateCard.plans).map((price) => ({
    id: price.providerPlanId,
    entity: "plan",
    period: "monthly",
    interval: 1,
    item: { amount: price.monthlyPaise, currency: "INR" },
  }));
  const clock = {
    fixed: 0,
    get seconds() {
      return this.fixed || Math.floor(Date.now() / 1000);
    },
  };
  function capture(order: Order) {
    order.status = "paid";
    order.amount_paid = order.amount;
    order.amount_due = 0;
    const payment: Payment = {
      entity: "payment",
      id: "pay_" + randomBytes(9).toString("hex"),
      order_id: order.id,
      status: "captured",
      amount: order.amount,
      currency: order.currency,
      amount_refunded: 0,
      refund_status: null,
      captured: true,
      created_at: clock.seconds,
    };
    payments.push(payment);
    return payment;
  }
  function charge(subscription: Subscription) {
    const amount = plans.find((row) => row.id === subscription.plan_id)!.item
      .amount;
    const payment: Payment = {
      entity: "payment",
      id: "pay_" + randomBytes(9).toString("hex"),
      order_id: "order_" + randomBytes(9).toString("hex"),
      invoice_id: "inv_" + randomBytes(9).toString("hex"),
      status: "captured",
      amount,
      currency: "INR",
      amount_refunded: 0,
      refund_status: null,
      captured: true,
      created_at: clock.seconds,
    };
    invoices.push({
      entity: "invoice",
      id: payment.invoice_id!,
      payment_id: payment.id,
      order_id: payment.order_id,
      subscription_id: subscription.id,
      billing_start: subscription.start_at,
      status: "paid",
      currency: "INR",
      amount,
      amount_paid: amount,
    });
    payments.push(payment);
    subscription.paid_count++;
    if (subscription.status === "authenticated") subscription.status = "active";
    return payment;
  }
  const server = createServer(async (request, response) => {
    const auth = "Basic " + Buffer.from(key + ":" + secret).toString("base64");
    if (request.headers.authorization !== auth) {
      response.writeHead(401).end();
      return;
    }
    if (faults.offline) {
      response.writeHead(503).end();
      return;
    }
    const url = new URL(request.url!, "http://127.0.0.1");
    response.setHeader("Content-Type", "application/json");
    const payment = payments.find(
      (item) => url.pathname.split("/")[3] === item.id,
    );
    if (
      request.method === "POST" &&
      payment &&
      url.pathname === "/v1/payments/" + payment.id + "/refund"
    ) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      refundRequests.push(payment.id);
      if (
        !data.receipt ||
        request.headers["x-refund-idempotency"] !== data.receipt ||
        data.amount !== payment.amount ||
        data.speed !== "normal" ||
        refunds.some((item) => item.payment_id === payment.id)
      ) {
        response.writeHead(400).end();
        return;
      }
      const refund = {
        entity: "refund" as const,
        id: "rfnd_" + randomBytes(9).toString("hex"),
        payment_id: payment.id,
        amount: data.amount,
        receipt: data.receipt,
        currency: "INR" as const,
        status: "pending",
      };
      refunds.push(refund);
      if (faults.loseRefund) {
        faults.loseRefund = false;
        response.destroy();
        return;
      }
      response.end(JSON.stringify(refund));
      return;
    }
    if (request.method === "GET") {
      if (payment && url.pathname === "/v1/payments/" + payment.id) {
        if (payment.id === faults.unavailablePayment) {
          response.writeHead(503).end();
          return;
        }
        response.end(JSON.stringify(payment));
        return;
      }
      if (
        payment &&
        url.pathname === "/v1/payments/" + payment.id + "/refunds"
      ) {
        const items = refunds.filter((item) => item.payment_id === payment.id);
        response.end(
          JSON.stringify({ entity: "collection", count: items.length, items }),
        );
        return;
      }
      if (url.pathname === "/v1/invoices") {
        const items = invoices.filter(
          (row) =>
            row.subscription_id === url.searchParams.get("subscription_id"),
        );
        response.end(
          JSON.stringify({ entity: "collection", count: items.length, items }),
        );
        return;
      }
      if (url.pathname === "/v1/subscriptions") {
        const query = url.searchParams;
        const skip = Number(query.get("skip"));
        const items = subscriptions
          .filter(
            (item) =>
              item.plan_id === query.get("plan_id") &&
              item.created_at >= Number(query.get("from")) &&
              item.created_at <= Number(query.get("to")),
          )
          .slice(skip, skip + Number(query.get("count")));
        response.end(
          JSON.stringify({ entity: "collection", count: items.length, items }),
        );
        return;
      }
      const plan = plans.find(
        (item) => url.pathname === "/v1/plans/" + item.id,
      );
      const subscription = subscriptions.find(
        (item) => url.pathname === "/v1/subscriptions/" + item.id,
      );
      if (plan || subscription) {
        const body = JSON.stringify(plan ?? subscription);
        if (subscription) await faults.beforeReply?.();
        response.end(body);
        return;
      }
    }
    const previous = subscriptions.find(
      (item) => url.pathname === "/v1/subscriptions/" + item.id + "/cancel",
    );
    if (request.method === "POST" && previous) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      cancellations.push(previous.id);
      if (faults.dropCancellation) {
        faults.dropCancellation = false;
        response.destroy();
        return;
      }
      if (
        data.cancel_at_cycle_end !== false ||
        previous.status === "cancelled"
      ) {
        response.writeHead(400).end();
        return;
      }
      previous.status = "cancelled";
      if (faults.loseCancellation) {
        faults.loseCancellation = false;
        response.destroy();
        return;
      }
      response.end(JSON.stringify(previous));
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/subscriptions") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const subscription: Subscription = {
        ...data,
        entity: "subscription",
        paid_count: 0,
        id: "sub_" + randomBytes(9).toString("hex"),
        status: "created",
        created_at: clock.seconds,
      };
      subscriptions.push(subscription);
      if (faults.unexpectedAuthorization) {
        response.end(
          JSON.stringify({
            ...subscription,
            status: "authenticated",
            payment_method: "card",
          }),
        );
        return;
      }
      if (faults.loseCreate) {
        faults.loseCreate = false;
        response.destroy();
        return;
      }
      response.end(JSON.stringify(subscription));
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/orders") {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const order: Order = {
        ...data,
        entity: "order",
        id: "order_" + randomBytes(9).toString("hex"),
        status: "created",
        amount_paid: 0,
        amount_due: data.amount,
        created_at: clock.seconds,
      };
      orders.push(order);
      await faults.beforeReply?.();
      if (faults.loseCreate) {
        faults.loseCreate = false;
        response.destroy();
        return;
      }
      response.end(JSON.stringify(order));
      return;
    }
    if (url.pathname === "/v1/orders" && request.method === "GET") {
      const items = orders.filter(
        (order) => order.receipt === url.searchParams.get("receipt"),
      );
      response.end(
        JSON.stringify({ entity: "collection", count: items.length, items }),
      );
      return;
    }
    const order = orders.find((item) => url.pathname.split("/")[3] === item.id);
    if (order && request.method === "GET") {
      if (url.pathname === "/v1/orders/" + order.id) {
        response.end(JSON.stringify(order));
        return;
      }
      if (url.pathname === "/v1/orders/" + order.id + "/payments") {
        const items = payments.filter(
          (payment) => payment.order_id === order.id,
        );
        await faults.beforePaymentList?.();
        response.end(
          JSON.stringify({ entity: "collection", count: items.length, items }),
        );
        return;
      }
    }
    response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a local server");
  return {
    settings: {
      ...paymentSettings,
      checkout: { ...paymentSettings.checkout, loopbackPort: address.port },
    },
    orders,
    charge,
    invoices,
    refunds,
    refundRequests,
    cancellations,
    subscriptions,
    plans,
    capture,
    payments,
    clock,
    faults,
    event(
      payment: Payment | Subscription,
      event = "payment.captured",
      id = randomBytes(10).toString("hex"),
      merchantId = paymentSettings.checkout.merchantId,
      charge?: Payment,
    ) {
      const data = JSON.stringify(
        {
          entity: "event",
          event,
          account_id: merchantId,
          created_at: clock.seconds,
          payload: {
            [payment.entity]: { entity: payment },
            ...(charge && { payment: { entity: charge } }),
            ...(event.startsWith("refund.") && {
              refund: { entity: { payment_id: payment.id } },
            }),
            ...(event.startsWith("payment.dispute.") && {
              dispute: { entity: { payment_id: payment.id } },
            }),
          },
        },
        null,
        2,
      );
      return {
        data,
        headers: {
          "Content-Type": "application/json",
          "X-Razorpay-Event-Id": id,
          "X-Razorpay-Signature": createHmac("sha256", webhook)
            .update(data)
            .digest("hex"),
        },
      };
    },
    renewalCallback(subscription: Subscription) {
      const payment = "pay_" + randomBytes(9).toString("hex");
      return {
        razorpay_subscription_id: subscription.id,
        razorpay_payment_id: payment,
        razorpay_signature: createHmac("sha256", secret)
          .update(payment + "|" + subscription.id)
          .digest("hex"),
      };
    },
    callback(payment: Payment) {
      return {
        razorpay_order_id: payment.order_id,
        razorpay_payment_id: payment.id,
        razorpay_signature: createHmac("sha256", secret)
          .update(payment.order_id + "|" + payment.id)
          .digest("hex"),
      };
    },
    env: {
      RAZORPAY_KEY_ID: key,
      RAZORPAY_KEY_SECRET: secret,
      RAZORPAY_WEBHOOK_SECRET: webhook,
    },
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}
