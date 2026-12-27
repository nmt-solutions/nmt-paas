import "server-only";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { getActiveApp, updateApp } from "@repo/database/access-layer/apps.dal";
import {
  createEnvVar,
  deactivateEnvVar,
} from "@repo/database/access-layer/env-vars.dal";
import { encrypt } from "./env-vars";
import { AppSelection } from "./deployment-inspection";

const appId = AppSelection.fields.appId;
export const AppConfig = Schema.Struct({
  appId,
  appName: Schema.NonEmptyString.check(Schema.isMaxLength(80)),
  rootDirectory: Schema.NonEmptyString,
  installCommand: Schema.NonEmptyString,
  buildCommand: Schema.NonEmptyString,
  startCommand: Schema.NonEmptyString,
  outputDirectory: Schema.NonEmptyString,
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
});

export const AppVariable = Schema.Struct({
  appId,
  key: Schema.NonEmptyString,
  value: Schema.String,
  env: Schema.optional(Schema.Literal("production")),
});

export const RemoveVariable = Schema.Struct({
  appId,
  envVarId: Schema.Int.check(Schema.isGreaterThan(0)),
});

class SettingMissing extends Data.TaggedError("SettingMissing")<{
  message: string;
}> {}
class SaveFailed extends Data.TaggedError("SaveFailed") {}

const save = Effect.fn("saveAppSetting")(function* (
  operation: () => Promise<boolean>,
  message = "App not found",
) {
  const changed = yield* Effect.tryPromise({
    try: operation,
    catch: () => new SaveFailed(),
  }).pipe(Effect.uninterruptible);
  if (!changed) return yield* new SettingMissing({ message });
  return { success: true };
});

const changes = {
  configure: (
    owner: string,
    { appId, appName, ...settings }: typeof AppConfig.Type,
  ) => save(() => updateApp(appId, owner, { appName, settings })),
  add: Effect.fn("addAppVariable")(function* (
    owner: string,
    input: typeof AppVariable.Type,
  ) {
    const app = yield* Effect.tryPromise({
      try: () => getActiveApp(input.appId, owner),
      catch: () => new SaveFailed(),
    });
    if (!app) return yield* new SettingMissing({ message: "App not found" });
    return yield* save(() =>
      createEnvVar(input.appId, owner, {
        key: input.key,
        encryptedValue: encrypt(input.value),
        projectId: app.projectId,
        env: input.env ?? "production",
      }),
    );
  }),
  remove: (owner: string, input: typeof RemoveVariable.Type) =>
    save(
      () => deactivateEnvVar(input.appId, input.envVarId, owner),
      "Environment variable not found",
    ),
};

export class AppChanges extends Context.Service<AppChanges, typeof changes>()(
  "web/services/AppChanges",
) {
  static readonly layer = Layer.succeed(AppChanges, changes);
}
