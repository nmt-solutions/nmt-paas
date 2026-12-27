import "server-only";
import {
  createPublicKey,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Data from "effect/Data";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import * as Schema from "effect/Schema";
import { taskModule } from "@nmt/jobs/contract";
import { database } from "@repo/database";
import type { ServiceSource, Execution } from "@repo/database/schema";
import {
  BuildContext,
  decodeExecution,
  publicationMessage,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import settings from "../../config/releases.json";
import { buildCanaryName } from "../../utils/secret-consumers";
import { releasePayload } from "../execution-identity";
import { releasesEnabled, runtimeChoice } from "../source-releases";
import evidence from "../../config/hardware-evidence.json";
import { registerTasks, TaskProblem, type JobBuild } from "./tasks";
import { SecretRoot, withBuildInputs } from "../scoped-secrets";
import { SecretCustody } from "../secret-custody";
import { currentBuild, type Target, type Provenance } from "./authority";
import { extractSource } from "./archive";
import { watchBuildLease } from "./build-lease";
import {
  inspectOutput,
  scannerLayout,
  SecretDetected,
  sha256,
} from "./inspection";
import { imagePartition, publishManifest, registryClient } from "./registry";
import { fetchCommit } from "./source";
import { writeRecipe } from "./recipe";
import { stageNode, UnsafeNode, type NodeRuntime } from "./node-runtime";
import { stagePackages } from "./npm-packages";
import images from "../../config/node-images.json";
import { scanRelease } from "./scanner";

class SourceUnavailable extends Data.TaggedError("SourceUnavailable") {}

type Receipt = NonNullable<Execution["publication"]>;
export type BuildHandoff = {
  scope: ExecutionCommand;
  context: string;
  secrets: string;
  output: string;
  signal: AbortSignal;
};
export type ManagementAdapters = {
  directory: string;
  sourceKey: KeyObject;
  publisherKey: KeyObject;
  baseImage: string;
  jobBaseImage: string;
  githubAppJwt: () => Promise<string>;
  registryBearer: (repository: string, signal: AbortSignal) => Promise<string>;
  registryRequest?: typeof fetch;
  request?: typeof fetch;
  runScanner?: Parameters<typeof scanRelease>[3];
};

// Each solve belongs to the authenticated execution that requested the files.
export type Solve = (handoff: BuildHandoff) => Promise<void>;

function pin(key: KeyObject) {
  return createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
}

function signature(key: KeyObject, message: string) {
  return sign(null, Buffer.from(message), key).toString("base64url");
}

function contextKey(target: Target) {
  return imagePartition(target) + ":" + target.requestId;
}

// Install only in the private management process. The context endpoint is
// behind the SDK's one-use request verifier. Never expose a browser route.
export function releaseManager(adapters: ManagementAdapters) {
  if (
    !releasesEnabled ||
    adapters.sourceKey.asymmetricKeyType !== "ed25519" ||
    adapters.publisherKey.asymmetricKeyType !== "ed25519" ||
    pin(adapters.sourceKey) !== settings.sourcePublicKey ||
    pin(adapters.publisherKey) !== settings.publisherPublicKey ||
    ![adapters.baseImage, adapters.jobBaseImage].every((image) =>
      /^[a-z0-9./_-]+@sha256:[a-f0-9]{64}$/.test(image),
    )
  )
    throw new Error("Publication unavailable");
  // The signed context request and the build are separate requests. Their
  // shared staging area belongs to the private manager until claimed or expired.
  const lifetime = Scope.makeUnsafe();
  function managed<A>(work: Effect.Effect<A>) {
    return Effect.acquireUseRelease(
      Effect.forkIn(work, lifetime),
      Fiber.join,
      Fiber.interrupt,
    );
  }

  const contexts = new Map<
    string,
    {
      directory: string;
      source: ServiceSource;
      archive: string;
      runtime?: NodeRuntime;
      packages: boolean;
      job?: JobBuild;
    }
  >();
  const staging = new Map<string, Promise<void>>();
  const discard = (directory: string) =>
    rm(directory, { recursive: true, force: true, maxRetries: 3 });

  async function stage(
    target: Target,
    source: ServiceSource,
    installationId: number,
    signal: AbortSignal,
    schedule: (expiry: Effect.Effect<void>) => void,
  ) {
    const id = contextKey(target);
    const directory = await mkdtemp(join(adapters.directory, "stage-"));
    let outcome: Provenance["outcome"] = "access";
    try {
      const bytes = await fetchCommit(
        { ...source, installationId },
        await adapters.githubAppJwt(),
        adapters.request ?? fetch,
        signal,
      );
      const archive = sha256(bytes);
      const context = join(directory, "context");
      const selected = join(context, "source");
      outcome = "source";
      const files = await extractSource(bytes, source.rootDirectory, selected);
      outcome = "dependencies";
      if (
        !(await scanRelease(
          "dependencies",
          selected,
          signal,
          adapters.runScanner,
        ))
      )
        throw new Error();
      // Resolve external inputs before claiming a guest or opening secrets.
      // The signed handoff has a much shorter deadline and stays offline.
      const packages = await stagePackages(context, signal);
      outcome = "runtime";
      const runtime = await stageNode(
        context,
        source.nodeVersion,
        signal,
      ).catch((error) => {
        if (error instanceof UnsafeNode) outcome = "runtimeUnsafe";
        throw error;
      });
      outcome = "access";
      signal.throwIfAborted();
      const job = await database.transaction(async (tx) => {
        const build = await currentBuild(tx, target);
        if (build.proof.archive && build.proof.archive !== archive)
          throw new Error();
        await build.save("staged", { archive });
        if (build.service.kind !== "job") return;
        const hardware = runtimeChoice(build.service, build.plan, evidence);
        if (!hardware) throw new Error();
        return {
          hardware,
          plan: build.plan,
          modules: files.filter(taskModule),
        };
      });
      signal.throwIfAborted();
      const expire = Effect.gen(function* () {
        if (contexts.get(id)?.directory !== directory) return;
        contexts.delete(id);
        yield* Effect.tryPromise(() => discard(directory)).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              console.warn("Could not discard expired build context.");
            }),
          ),
        );
      });
      contexts.set(id, { directory, source, archive, job, runtime, packages });
      schedule(Effect.sleep("60 seconds").pipe(Effect.ensuring(expire)));
    } catch {
      await discard(directory);
      await database.transaction(async (tx) => {
        const build = await currentBuild(tx, target);
        if (build.proof.outcome === "selected") await build.save(outcome);
      });
      throw new Error("Source unavailable");
    }
  }

  const context = Effect.fnUntraced(
    function* (request: typeof BuildContext.Type) {
      let expiry: Effect.Effect<void> | undefined;
      return yield* joinedRequest({
        try: async (signal) => {
          const { ownerId, projectId, serviceId, environmentId, challenge } =
            request;
          Schema.decodeUnknownSync(BuildContext)(request, {
            onExcessProperty: "error",
          });
          const target = {
            ownerId,
            projectId,
            serviceId,
            environmentId,
            requestId: request.release.id,
          };
          const { release, source } = await database.transaction((tx) =>
            currentBuild(tx, target),
          );
          const { rootDirectory, installCommand, buildCommand, startCommand } =
            source;
          if (
            !isDeepStrictEqual(request, {
              ownerId,
              projectId,
              serviceId,
              environmentId,
              challenge,
              release: releasePayload(release),
              installationId: release.installationId,
              rootDirectory,
              ...(source.nodeVersion && { nodeVersion: source.nodeVersion }),
              installCommand,
              buildCommand,
              startCommand,
            })
          )
            throw new Error();
          const id = contextKey(target);
          if (!contexts.has(id)) {
            let work = staging.get(id);
            if (!work) {
              work = stage(
                target,
                source,
                release.installationId,
                signal,
                (timer) => {
                  expiry = timer;
                },
              ).finally(() => staging.delete(id));
              staging.set(id, work);
            }
            await work;
          }
          return {
            signature: signature(
              adapters.sourceKey,
              "nmt-build-context-v1\n" + JSON.stringify(request),
            ),
          };
        },
        catch: () => new SourceUnavailable(),
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            // The last interruption may race a completed stage. The staging
            // fiber owns the timer even if the signed response was lost.
            if (!expiry) return Effect.void;
            return Effect.forkIn(expiry, lifetime, {
              startImmediately: true,
            }).pipe(Effect.asVoid);
          }),
        ),
      );
    },
    Effect.catch(() => Effect.succeed(null)),
  );

  const build = Effect.fnUntraced(function* (
    input: ExecutionCommand,
    solve: Solve,
  ) {
    const clock = yield* Clock.Clock;
    const scope = yield* Effect.try(() => decodeExecution(input)).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    if (!scope) return null;
    const id = contextKey(scope);
    const staged = contexts.get(id);
    const release = scope.release;
    if (!release) return null;
    if (!staged) {
      // A lost reply may be recovered without another solve or upload.
      return yield* Effect.tryPromise(() =>
        database.transaction(async (tx) => {
          const { proof } = await currentBuild(tx, scope, scope);
          return proof.outcome === "published" ? (proof.receipt ?? null) : null;
        }),
      ).pipe(Effect.catch(() => Effect.succeed(null)));
    }
    let delivered = false;
    let failure: Provenance["outcome"] = "access";
    let taskProblem: string | undefined;
    const run = withBuildInputs(
      scope,
      async (inputs, signal, verifyCustody) => {
        if (contexts.get(id) !== staged) throw new SourceUnavailable();
        delivered = true;
        contexts.delete(id);
        const { directory, source, runtime } = staged;
        const canary = Buffer.from(randomBytes(32).toString("hex"));
        const context = join(directory, "context");
        const secrets = join(directory, "secrets");
        const output = join(directory, "output");
        const markers = [canary, ...inputs.values()];
        const lease = watchBuildLease(
          scope,
          () => clock.currentTimeMillisUnsafe(),
          () =>
            database.transaction(async (tx) => {
              const current = await currentBuild(tx, scope, scope);
              if (
                !current.run ||
                current.proof.archive !== staged.archive ||
                !["building", "publishing"].includes(current.proof.outcome)
              ) {
                throw new SourceUnavailable();
              }
              await current.inputs();
              await verifyCustody();
              return current.run;
            }),
        );
        const bounded = AbortSignal.any([signal, lease.signal]);
        try {
          bounded.throwIfAborted();
          await mkdir(secrets, { mode: 0o700 });
          await mkdir(output, { mode: 0o700 });
          if (inputs.has(buildCanaryName)) throw new Error();
          const mounts = new Map(inputs);
          mounts.set(buildCanaryName, canary);
          const node = runtime ?? {
            version: images.defaultVersion,
            digest: (staged.job
              ? adapters.jobBaseImage
              : adapters.baseImage
            ).split("@sha256:")[1]!,
          };
          await database.transaction(async (tx) => {
            const current = await currentBuild(tx, scope, scope);
            if (
              current.proof.outcome !== "building" ||
              current.proof.archive !== staged.archive
            )
              throw new Error();
            await current.inputs();
            await verifyCustody();
            await current.save("building", { node });
          });
          await writeRecipe(
            context,
            source,
            adapters,
            [...mounts.keys()],
            staged.job,
            runtime,
            staged.packages,
          );
          for (const [name, value] of mounts) {
            await writeFile(join(secrets, name), value, {
              mode: 0o400,
              flag: "wx",
            });
          }
          failure = "failed";
          bounded.throwIfAborted();
          await solve({
            scope,
            context,
            secrets,
            output,
            signal: bounded,
          });
          await discard(secrets);
          bounded.throwIfAborted();
          failure = "invalid";
          const inspected = await inspectOutput(
            output,
            release,
            markers,
            !!staged.job,
          ).catch((error) => {
            if (error instanceof SecretDetected) failure = "secret";
            throw error;
          });
          let registration: Provenance["registration"];
          if (staged.job) {
            failure = "failed";
            try {
              registration = registerTasks(
                staged.job,
                inspected.discovery,
                source.rootDirectory,
              );
            } catch (error) {
              // Never persist module exceptions, build logs or arbitrary guest messages.
              if (error instanceof TaskProblem) taskProblem = error.message;
              throw error;
            }
          }
          failure = "image";
          if (
            !(await scanRelease(
              "image",
              await scannerLayout(output, inspected),
              bounded,
              adapters.runScanner,
            ))
          )
            throw new Error();
          bounded.throwIfAborted();
          const authorizeUpload = async (phase: "building" | "publishing") => {
            failure = "access";
            await database.transaction(async (tx) => {
              const current = await currentBuild(tx, scope, scope);
              if (
                current.proof.outcome !== phase ||
                current.proof.archive !== staged.archive
              ) {
                throw new Error();
              }
              await current.inputs();
              await verifyCustody();
              if (phase === "building") {
                await current.reserveImage(inspected.image, inspected.bytes);
              }
            });
            bounded.throwIfAborted();
            failure = "unconfirmed";
          };
          await authorizeUpload("building");
          const partition = imagePartition(scope);
          await publishManifest(
            registryClient(
              await adapters.registryBearer(
                "nmt-solutions/service-" + partition,
                bounded,
              ),
              bounded,
              adapters.registryRequest ?? adapters.request,
              { partition, role: "publisher" },
            ),
            partition,
            inspected,
            () => authorizeUpload("publishing"),
          );
          bounded.throwIfAborted();
          const { image, bytes, unpacked } = inspected;
          const receipt: Receipt = {
            image,
            bytes,
            unpacked,
            signature: signature(
              adapters.publisherKey,
              publicationMessage(scope, { image, bytes, unpacked }),
            ),
          };
          await database.transaction(async (tx) => {
            const current = await currentBuild(tx, scope, scope);
            if (current.proof.outcome !== "publishing") throw new Error();
            await current.inputs();
            await verifyCustody();
            bounded.throwIfAborted();
            await current.save("published", { receipt, registration });
          });
          bounded.throwIfAborted();
          return receipt;
        } finally {
          canary.fill(0);
          await lease.close();
          await discard(directory);
        }
      },
    );
    return yield* run.pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretCustody.layer),
      Effect.catch(() =>
        Effect.tryPromise(async () => {
          if (!delivered) return null;
          await database.transaction(async (tx) => {
            const current = await currentBuild(tx, scope, scope);
            if (
              current.proof.outcome === "building" ||
              current.proof.outcome === "publishing"
            )
              await current.save(failure, { taskProblem });
          });
          return null;
        }).pipe(Effect.catch(() => Effect.succeed(null))),
      ),
    );
  });
  return {
    context: (request: typeof BuildContext.Type) => managed(context(request)),
    build: (input: ExecutionCommand, solve: Solve) =>
      managed(build(input, solve)),
    close: Scope.close(lifetime, Exit.void),
  };
}
