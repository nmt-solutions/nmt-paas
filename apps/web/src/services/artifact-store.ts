import "server-only";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import review from "../config/artifacts.json";
import { privateArtifacts, StorageFailure } from "./artifact-objects";

export const artifactsEnabled =
  review.enabled && review.passed.some((gate: string) => gate === "P10");

export class ArtifactStore extends Context.Service<
  ArtifactStore,
  ReturnType<typeof privateArtifacts>
>()("web/artifacts/ArtifactStore") {
  static readonly layer = Layer.effect(
    ArtifactStore,
    Effect.gen(function* () {
      const unavailable = () => new StorageFailure({ reason: "unavailable" });
      if (!artifactsEnabled) return yield* unavailable();
      const connection = yield* Config.all({
        endpoint: Config.String("ARTIFACT_ENDPOINT"),
        id: Config.Redacted("ARTIFACT_ACCESS_KEY"),
        secret: Config.Redacted("ARTIFACT_SECRET"),
        // A co-located broker must still have independent authority.
        backupId: Config.Redacted("POSTGRES_BACKUP_ACCESS_KEY").pipe(
          Config.withDefault(Redacted.make("")),
        ),
        backupSecret: Config.Redacted("POSTGRES_BACKUP_SECRET").pipe(
          Config.withDefault(Redacted.make("")),
        ),
      }).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv(),
        ),
        Effect.mapError(unavailable),
      );
      const accessKeyId = Redacted.value(connection.id);
      const secretAccessKey = Redacted.value(connection.secret);
      if (
        accessKeyId === Redacted.value(connection.backupId) ||
        secretAccessKey === Redacted.value(connection.backupSecret)
      )
        return yield* unavailable();
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (value) => Effect.sync(() => value.abort()),
      );
      return yield* Effect.try({
        try: () =>
          privateArtifacts(
            {
              endpoint: connection.endpoint,
              bucket: review.bucket,
              accessKeyId,
              secretAccessKey,
            },
            controller.signal,
          ),
        catch: unavailable,
      });
    }),
  );
}
