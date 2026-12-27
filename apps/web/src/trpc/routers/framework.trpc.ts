import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { inspectRepository } from "@/services/github";
import { runGithub } from "../github";
import { authenticatedProcedure, createTRPCRouter } from "../init";
import { FRAMEWORK_PRESETS } from "@/constants/frameworks";

const selection = Schema.Struct({
  provider: Schema.Literal("github"),
  owner: Schema.NonEmptyString,
  repo: Schema.NonEmptyString,
  branch: Schema.NonEmptyString,
});

export const frameworkRouter = createTRPCRouter({
  getFrameworks: authenticatedProcedure.query(() =>
    Object.values(FRAMEWORK_PRESETS("github")),
  ),
  getFrameworkPreset: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(selection))
    .query(({ ctx, input, signal }) =>
      runGithub(
        inspectRepository(ctx.userInfo.user.id, input).pipe(
          Effect.map(({ frameworkPreset }) => frameworkPreset),
        ),
        signal,
      ),
    ),
});
