import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import host from "@/config/private-host.json";
import {
  privateMode,
  privateOperator,
  signedBy,
} from "@/services/private-host";
import {
  command,
  report,
  review,
  list,
  recordReview,
  enqueue,
  sync,
} from "@/services/preview-releases";
import { waitForDispatch } from "@/services/preview-events";
import { requestBytes } from "@/services/request-body";

export const maxDuration = 300;
const strict = { onExcessProperty: "error" } as const;
const refuse = (status: number) => new Response(null, { status });

export async function GET(request: Request) {
  if (request.headers.has("authorization") || !(await privateOperator()))
    return refuse(403);
  return list();
}

export async function POST(request: Request) {
  if (
    !privateMode() ||
    request.headers.has("authorization") ||
    request.headers.get("origin") !== host.origin
  )
    return refuse(403);
  const hostSig = request.headers.get("x-nmt-host");
  const operatorSig = request.headers.get("x-nmt-operator");
  if (hostSig !== null && operatorSig !== null) return refuse(403);
  const signed = hostSig !== null || operatorSig !== null;
  if (
    signed &&
    (request.headers.has("sec-fetch-site") ||
      request.headers.get("cookie")?.includes("__Host-nmt-session="))
  )
    return refuse(403);
  const principal = signed ? "operator-key" : await privateOperator();
  if (!principal) return refuse(403);
  try {
    const bytes = await Effect.runPromise(requestBytes(request, 2048));
    if (
      signed &&
      !signedBy(
        hostSig !== null ? "host" : "operator",
        bytes,
        hostSig ?? operatorSig ?? "",
      )
    )
      return refuse(403);
    const body = JSON.parse(bytes.toString("utf8"));
    if (
      !Number.isSafeInteger(body.stamp) ||
      Math.abs(Date.now() - body.stamp) > 60000
    )
      return refuse(403);
    if (hostSig !== null) {
      if (body.action === "watch") return waitForDispatch(request.signal);
      return sync(Schema.decodeUnknownSync(report, strict)(body));
    }
    if (operatorSig !== null && body.action === "list") return list();
    if (body.action === "review") {
      // Only a signed-in human can approve the exact release under test.
      if (signed) return refuse(403);
      return recordReview(
        Schema.decodeUnknownSync(review, strict)(body),
        principal,
      );
    }
    return enqueue(Schema.decodeUnknownSync(command, strict)(body), principal);
  } catch {
    return refuse(400);
  }
}
