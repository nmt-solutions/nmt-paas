import * as Effect from "effect/Effect";
import { acceptNoticeEvent } from "@/services/notice-events";

export async function POST(request: Request) {
  const status = await Effect.runPromise(acceptNoticeEvent(request));
  return new Response(null, { status });
}
