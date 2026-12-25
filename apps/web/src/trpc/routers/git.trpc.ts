import * as Schema from "effect/Schema";
import { authenticatedProcedure, createTRPCRouter } from "../init";
import { getGithubRepositories, inspectRepository } from "@/services/github";
import { runGithub } from "../github";

const provider = Schema.Struct({ gitProvider: Schema.Literal("github") });
const selection = Schema.Struct({
  ...provider.fields,
  repoId: Schema.NonEmptyString,
  repo: Schema.NonEmptyString,
  branch: Schema.NonEmptyString,
});

export const gitRouter = createTRPCRouter({
  getRepositories: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(provider))
    .query(({ ctx, signal }) =>
      runGithub(getGithubRepositories(ctx.userInfo.user.id), signal),
    ),
  getRepository: authenticatedProcedure
    .input(Schema.toStandardSchemaV1(selection))
    .query(({ ctx, input, signal }) =>
      runGithub(inspectRepository(ctx.userInfo.user.id, input), signal),
    ),
});
