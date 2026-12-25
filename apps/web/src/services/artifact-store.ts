import "server-only";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import review from "../config/artifacts.json";
import {
  privateArtifacts,
  StorageFailure,
  type Manifest,
} from "./artifact-objects";

export const artifactsEnabled =
  review.enabled && review.passed.some((gate: string) => gate === "P10");

// A task can be interrupted before the shared store scope closes. Tie all
// requests in its multipart transfer or verification to that same cancellation.
function scopedStore(
  settings: Parameters<typeof privateArtifacts>[0],
  lifetime: AbortSignal,
) {
  const client = privateArtifacts(settings, lifetime);
  const forRequest = (signal?: AbortSignal) =>
    signal
      ? privateArtifacts(settings, AbortSignal.any([lifetime, signal]))
      : client;
  return {
    read: (file: Manifest, signal?: AbortSignal) =>
      forRequest(signal).read(file),
    publish: (file: Manifest, data: Buffer, signal?: AbortSignal) =>
      forRequest(signal).publish(file, data),
    remove: (file: Manifest, signal?: AbortSignal) =>
      forRequest(signal).remove(file),
  };
}

export class ArtifactStore extends Context.Service<
  ArtifactStore,
  ReturnType<typeof scopedStore>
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
          scopedStore(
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
