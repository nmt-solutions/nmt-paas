import { TRPCError } from "@trpc/server";
import * as Effect from "effect/Effect";
import { Github, type GithubError } from "@/services/github";

export function runGithub<A>(
  program: Effect.Effect<A, GithubError, Github>,
  signal?: AbortSignal,
) {
  return Effect.runPromise(
    program.pipe(
      Effect.provide(Github.layer),
      Effect.mapError(({ code, message }) => new TRPCError({ code, message })),
    ),
    { signal },
  );
}
