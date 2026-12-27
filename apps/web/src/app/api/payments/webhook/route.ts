import * as Effect from "effect/Effect";
import { acceptPaymentEvent } from "@/services/payment-events";

export async function POST(request: Request) {
  const status = await Effect.runPromise(acceptPaymentEvent(request));
  return new Response(null, { status });
}
