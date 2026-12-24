import * as Effect from "effect/Effect";
import { consoleSession } from "@/services/console-session";
import { confirmCheckout, PaymentRejected } from "@/services/payments";

export async function POST(request: Request) {
  const session = await consoleSession();
  if (!session) return new Response(null, { status: 401 });
  const status = await Effect.runPromise(
    Effect.tryPromise({
      try: () => request.json() as Promise<unknown>,
      catch: () => new PaymentRejected(),
    }).pipe(
      Effect.flatMap((input) => confirmCheckout(session.user.id, input)),
      Effect.as(204),
      Effect.catch((error) =>
        Effect.succeed(error._tag === "PaymentRejected" ? 400 : 503),
      ),
    ),
  );
  return new Response(null, { status });
}
