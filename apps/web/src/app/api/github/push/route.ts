import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import env from "@/env/vars";
import { acceptPush, Push } from "@/services/automatic-releases";
import { releasesEnabled } from "@/services/source-releases";

const maximumBytes = 25 * 1024 * 1024;
const decodePush = Schema.decodeUnknownEffect(Schema.fromJsonString(Push));
const deliveryId = Schema.is(Schema.String.check(Schema.isUUID()));

class InvalidDelivery extends Schema.TaggedError<InvalidDelivery>()(
  "InvalidDelivery",
  {
    status: Schema.Int,
  },
) {}

async function signedBody(request: Request, secret: string) {
  const signature = request.headers.get("x-hub-signature-256");
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature))
    throw new InvalidDelivery({ status: 401 });
  if (!request.body) throw new InvalidDelivery({ status: 400 });
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) throw new InvalidDelivery({ status: 413 });
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const body = Buffer.concat(chunks);
  const expected = createHmac("sha256", secret).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"))) {
    throw new InvalidDelivery({ status: 401 });
  }
  return body;
}

const receive = Effect.fn("receivePush")(function* (request: Request) {
  if (!releasesEnabled) return 503;
  const secret = env.variables.GITHUB_APP_WEBHOOK_SECRET;
  if (!secret) return 503;
  const body = yield* Effect.tryPromise({
    try: () => signedBody(request, secret),
    catch: (cause) =>
      cause instanceof InvalidDelivery
        ? cause
        : new InvalidDelivery({ status: 400 }),
  });
  if (request.headers.get("x-github-event") !== "push") return 204;
  const delivery = request.headers.get("x-github-delivery");
  if (!deliveryId(delivery)) return 400;
  const event = yield* decodePush(body.toString("utf8")).pipe(
    Effect.mapError(() => new InvalidDelivery({ status: 400 })),
  );
  if (event.deleted || !event.ref.startsWith("refs/heads/")) return 204;
  yield* acceptPush(event, {
    delivery,
    digest: createHash("sha256").update(body).digest("hex"),
  });
  return 202;
});

export async function POST(request: Request) {
  const status = await Effect.runPromise(
    receive(request).pipe(
      Effect.catch((error) =>
        Effect.succeed(error instanceof InvalidDelivery ? error.status : 503),
      ),
    ),
  );
  return new Response(null, { status });
}
