import * as Effect from "effect/Effect";
import { NextResponse } from "next/server";
import { ConsoleIdentity } from "@/services/console-session";
import { beginLogin } from "@/services/login-request";

export function GET(request: Request) {
  return Effect.runPromise(
    beginLogin().pipe(
      Effect.provide(ConsoleIdentity.layer),
      Effect.catch(() =>
        Effect.succeed(
          new NextResponse("Sign-in is unavailable. Try again.", {
            status: 503,
          }),
        ),
      ),
    ),
    { signal: request.signal },
  );
}
