import { managementLimit } from "@/services/management-limit";
import { plansOnly } from "@/config/billing-policy";
import { requestBytes } from "@/services/request-body";
import * as Effect from "effect/Effect";
import { consoleSession } from "@/services/console-session";
import { confirmCheckout, PaymentRejected } from "@/services/payments";

export async function POST(request: Request) {
  if (plansOnly) return new Response(null, { status: 404 });

  const session = await consoleSession();
  if (!session) return new Response(null, { status: 401 });
  const refusal = await Effect.runPromise(managementLimit(session.user.id));
  if (refusal) return refusal;
  const status = await Effect.runPromise(
    requestBytes(request, 65536).pipe(
      Effect.mapError(() => new PaymentRejected()),
      Effect.flatMap((bytes) =>
        Effect.try({
          try: () =>
            JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            ) as unknown,
          catch: () => new PaymentRejected(),
        }),
      ),
      Effect.flatMap((input) => confirmCheckout(session.user.id, input)),
      Effect.as(204),
      Effect.catch((error) =>
        Effect.succeed(error._tag === "PaymentRejected" ? 400 : 503),
      ),
    ),
  );
  return new Response(null, { status });
}
