import * as Effect from "effect/Effect";
import { acceptPaymentEvent } from "@/services/payment-events";
import { plansOnly } from "@/config/billing-policy";

export async function POST(request: Request) {
  if (plansOnly) return new Response(null, { status: 404 });

  const status = await Effect.runPromise(acceptPaymentEvent(request));
  return new Response(null, { status });
}
