import type { ServerResponse } from "node:http";
import * as Effect from "effect/Effect";
import type { RequestHandler } from "express";

const owners = new WeakMap<ServerResponse, Set<Promise<unknown>>>();

export function hostRequests() {
  const active = new Set<Promise<unknown>>();
  const register: RequestHandler = (_request, response, next) => {
    owners.set(response, active);
    next();
  };
  return {
    register,
    // Closing sockets initiates interruption. Wait for the corresponding
    // request finalizers before the process releases its queue connection.
    drain: () => Promise.allSettled(active),
  };
}

// IncomingMessage closes when its body is read. The response's close event
// tracks the client's lifetime through a pending command or a long-lived SSE.
export async function runHostRequest<A>(
  response: ServerResponse,
  program: Effect.Effect<A>,
) {
  const disconnected = Effect.callback<undefined>((resume) => {
    const close = () => resume(Effect.succeed(undefined));
    if (response.destroyed) {
      close();
      return;
    }
    response.once("close", close);
    return Effect.sync(() => {
      response.off("close", close);
    });
  });
  const active = owners.get(response);
  const request = Effect.runPromise(Effect.raceFirst(disconnected, program));
  active?.add(request);
  try {
    return await request;
  } finally {
    active?.delete(request);
  }
}
