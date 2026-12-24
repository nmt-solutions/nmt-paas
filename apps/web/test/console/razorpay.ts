import { createServer } from "node:http";
import { once } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import { quotePrices } from "./quote-prices";

const paymentSettings = {
  ...quotePrices,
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

export async function razorpayFixture() {
  const key = "rzp_test_" + randomBytes(10).toString("hex");
  const secret = randomBytes(32).toString("hex");
  const webhook = randomBytes(32).toString("hex");
  const faults: {
    loseCreate: boolean;
    offline: boolean;
    beforeReply?: () => Promise<void>;
  } = { loseCreate: false, offline: false };
  const orders: Order[] = [];
  const payments: Payment[] = [];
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
    capture,
    payments,
    clock,
    faults,
    event(
      payment: Payment,
      event = "payment.captured",
      id = randomBytes(10).toString("hex"),
      merchantId = paymentSettings.checkout.merchantId,
    ) {
      const data = JSON.stringify(
        {
          entity: "event",
          event,
          account_id: merchantId,
          created_at: clock.seconds,
          payload: {
            payment: { entity: payment },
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
