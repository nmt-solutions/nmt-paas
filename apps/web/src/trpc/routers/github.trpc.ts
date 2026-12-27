import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  Github,
  GithubCallback,
  getGithubRepositories,
  startConnection,
  verifyConnection,
} from "@/services/github";
import { runGithub } from "../github";
import { authenticatedProcedure, createTRPCRouter } from "../init";

export const githubRouter = createTRPCRouter({
  connectGithub: authenticatedProcedure.mutation(({ ctx, signal }) =>
    runGithub(startConnection(ctx.userInfo.user.id), signal),
  ),

  verifyGithubInstall: authenticatedProcedure
    .input(
      Schema.toStandardSchemaV1(GithubCallback, {
        leafHook: () => "Invalid GitHub callback.",
        checkHook: () => "Invalid GitHub callback.",
      }),
    )
    .mutation(({ ctx, input, signal }) =>
      runGithub(verifyConnection(ctx.userInfo.user.id, input), signal),
    ),

  getGithubConnected: authenticatedProcedure.query(({ ctx, signal }) =>
    runGithub(
      Github.use((provider) => provider.forOwner(ctx.userInfo.user.id)).pipe(
        Effect.isSuccess,
        Effect.map((connected) => ({ connected })),
      ),
      signal,
    ),
  ),

  getGithubAppForUser: authenticatedProcedure.query(({ ctx, signal }) =>
    runGithub(
      Github.use((provider) => provider.forOwner(ctx.userInfo.user.id)).pipe(
        Effect.map(({ appName }) => ({ connected: true, appName })),
      ),
      signal,
    ),
  ),

  getUserGithubRepos: authenticatedProcedure.query(({ ctx, signal }) =>
    runGithub(getGithubRepositories(ctx.userInfo.user.id), signal),
  ),
});
