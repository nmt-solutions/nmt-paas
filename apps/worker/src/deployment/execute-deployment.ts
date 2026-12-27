import { addAbortSignal, PassThrough, type Readable } from "node:stream";
import { finished } from "node:stream/promises";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import {
  appCoordinator,
  failure,
  step,
  type DeploymentFailure,
} from "./operations.js";
import { publishImage } from "./publish-image.js";
import { cloneRepository } from "./docker-command-adapter.js";
import type Docker from "dockerode";
import type {
  DeploymentCleanup,
  DeploymentCleanupArtifact,
} from "@repo/database/schema";
import {
  DiagnosticOutput,
  redactDiagnostic,
  registerDiagnosticSecrets,
  safeDiagnosticError,
  withDeploymentDiagnostics,
} from "../services/diagnostics.js";

export const deploymentDelivery = Schema.Struct({
  userId: Schema.NonEmptyString,
  deploymentId: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  operation: Schema.optionalKey(Schema.Literal("publish")),
});

const deploymentRequest = Schema.Struct({
  ...deploymentDelivery.fields,
  operation: Schema.optionalKey(Schema.Literals(["publish", "cleanup"])),
});
export type DeploymentRequest = typeof deploymentRequest.Type;

export type DeploymentScope = Pick<
  DeploymentRequest,
  "deploymentId" | "userId"
> & { signal?: AbortSignal };

class DeploymentNotFoundError extends Error {
  constructor() {
    super("Deployment not found");
  }
}

type DeploymentStatus =
  | "queued"
  | "cloning"
  | "installing"
  | "building"
  | "starting"
  | "success"
  | "failed";

type DeploymentSnapshot = {
  canExecute: boolean;
  status?: string;
  userId?: string;
  cleanup?: DeploymentCleanup | null;
  appId: number;
  repoId: number;
  branch: string;
  commit: string;
  env: "production" | "preview";
  app: {
    appName: string;
    projectId: number;
    appDomains: { domain: string; env: "production" | "preview" }[];
    frameworkConfig: {
      port: number;
      rootDirectory: string;
      installCommand: string;
      buildCommand: string;
      startCommand: string;
    } | null;
  } | null;
};

type CleanupSnapshot = Pick<
  DeploymentSnapshot,
  "appId" | "userId" | "status" | "cleanup"
>;

export type PublicationRecord = {
  deploymentId: number;
  imageId: string;
  imageName: string;
  status: "pending" | "publishing" | "published" | "failed";
  lastError: string | null;
};

export type CloneSource = {
  url: string;
  authorization: () => Buffer;
};

export type DeploymentExecutionDependencies = {
  withAppLifecycle: typeof import("@repo/database/access-layer/lifecycle").withAppLifecycle;
  getPublication: (
    deploymentId: number,
    userId: string,
  ) => Promise<PublicationRecord | undefined>;
  recordPublication: (
    image: Pick<PublicationRecord, "deploymentId" | "imageId" | "imageName">,
    userId: string,
  ) => Promise<unknown>;
  updatePublication: (
    deploymentId: number,
    state: Pick<PublicationRecord, "status" | "lastError">,
    userId: string,
  ) => Promise<unknown>;
  getDeployment: (
    id: number,
    userId: string,
  ) => Promise<DeploymentSnapshot | undefined>;
  getCleanupTarget?: (
    id: number,
    userId: string,
  ) => Promise<CleanupSnapshot | undefined>;
  saveDeploymentCleanup: (
    id: number,
    cleanup: DeploymentCleanup,
    userId: string,
  ) => Promise<unknown>;
  updateDeployment: (
    params: { id: number; status: DeploymentStatus; executionComplete?: true },
    userId: string,
  ) => Promise<unknown>;
  createDeploymentLogs: (log: {
    deploymentId: number;
    message: string;
    createdBy: string;
    ownerId?: string;
    cleanup?: boolean;
  }) => Promise<unknown>;
  getDocker: () => Promise<Docker>;
  getCleanupDocker?: () => Promise<Docker>;
  // Register acquisition synchronously, before starting or preparing the builder.
  createBuilderContainer: (
    scope: DeploymentScope,
    onAcquired: (container: Docker.Container) => void,
  ) => Promise<Docker.Container>;
  executeCommand: (
    container: Docker.Container,
    command: string[],
    scope: DeploymentScope,
    workingDirectory?: string,
    stage?: string,
    authorization?: () => Buffer,
  ) => Promise<void>;
  getCloneSource: (
    userId: string,
    repositoryId: number,
  ) => Effect.Effect<CloneSource, DeploymentFailure>;
  registerLegacyDiagnostics: (
    projectId: number,
    env: "production" | "preview",
    userId: string,
  ) => Promise<void>;
  registry: { username: string; password: string; server?: "localhost:5000" };
  hostedZones: readonly string[];
};

type DeploymentContainer = {
  Id: string;
  Names: string[];
  State: string;
  Labels?: Record<string, string>;
};

/**
 * Construct once per worker process to share its app locks.
 * No production adapters are loaded or opened by this module.
 * A successful execution confirms container start, without an application
 * readiness check. Replacement retirement is awaited; publication is background.
 */
export const createDeploymentExecutor = ({
  withAppLifecycle,
  getDeployment,
  getCleanupTarget = getDeployment,
  saveDeploymentCleanup,
  getPublication,
  recordPublication,
  updatePublication,
  updateDeployment,
  createDeploymentLogs,
  getDocker,
  getCleanupDocker = getDocker,
  createBuilderContainer,
  executeCommand,
  getCloneSource,
  registerLegacyDiagnostics,
  hostedZones,
  registry,
}: DeploymentExecutionDependencies) => {
  const deploymentContainerName = (deploymentId: number) =>
    `deployment-${deploymentId}`;

  const lifetime = Scope.makeUnsafe("parallel");
  const withAppLock = appCoordinator(withAppLifecycle);

  /**
   * Serializes deployment log writes.
   *
   * Docker can emit many log chunks at once. We don't want multiple
   * database writes for the same deployment racing each other.
   */
  class DeploymentLogQueue {
    private queue: Promise<void> = Promise.resolve();

    constructor(
      private readonly deploymentId: number,
      private readonly createdBy: string,
    ) {}

    drain() {
      return this.queue;
    }

    add(message: string): Promise<void> {
      const value = redactDiagnostic(message);

      this.queue = this.queue
        .then(async () => {
          if (!value.trim()) {
            return;
          }

          await createDeploymentLogs({
            deploymentId: this.deploymentId,
            message: value,
            createdBy: this.createdBy,
          });
        })
        .catch((error) => {
          console.error(
            `Failed to save deployment log for ${this.deploymentId}:`,
            safeDiagnosticError(error),
          );
        });

      return this.queue;
    }
  }

  const getRootDirectory = (rootDirectory: string) => {
    const normalized = rootDirectory.trim();

    if (!normalized || normalized === "./" || normalized === "/") {
      return "/app";
    }

    return `/app/${normalized.replace(/^\.?\//, "")}`;
  };

  const getDeploymentContainers = async (
    docker: Docker,
    appId: number,
    deploymentId: number,
    appDomain: string,
  ): Promise<DeploymentContainer[]> => {
    const containers = await docker.listContainers({
      all: true,
    });

    return containers.filter((container) => {
      if (
        container.Names.includes(`/${deploymentContainerName(deploymentId)}`)
      ) {
        return false;
      }

      const labels = container.Labels ?? {};

      if (labels["nmt.app-id"] !== undefined) {
        return labels["nmt.app-id"] === String(appId);
      }

      return Object.entries(labels).some(
        ([label, value]) =>
          label.startsWith("traefik.http.routers.deployment-") &&
          label.endsWith(".rule") &&
          value === `Host(\`${appDomain}\`)`,
      );
    });
  };

  const streamDeploymentLogs = (
    docker: Docker,
    container: Docker.Container,
    deploymentId: number,
    userId: string,
  ) =>
    step(async (signal) => {
      const stream = (await container.logs({
        abortSignal: signal,
        follow: true,
        stdout: true,
        stderr: true,
        timestamps: true,
      })) as Readable;
      const logQueue = new DeploymentLogQueue(deploymentId, userId);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const output = new DiagnosticOutput();
      const errors = new DiagnosticOutput();

      // Docker demultiplexes synchronously and does not honor destination
      // backpressure. Pause until the last write for this chunk has settled.
      let pending = 0;
      const save = (message: string) => {
        if (!message.trim()) return;
        stream.pause();
        pending++;
        void logQueue.add(message).finally(() => {
          pending--;
          if (!pending && !stream.destroyed) stream.resume();
        });
      };

      try {
        const done = finished(stream, { cleanup: true });
        addAbortSignal(signal, stream);
        stdout.on("data", (chunk: Buffer) => save(output.write(chunk)));
        stderr.on("data", (chunk: Buffer) => save(errors.write(chunk)));
        docker.modem.demuxStream(stream, stdout, stderr);
        await done;
        save(output.end());
        save(errors.end());
      } finally {
        stream.destroy();
        stdout.destroy();
        stderr.destroy();
        await logQueue.drain();
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error(
            `Docker log stream error for ${deploymentId}:`,
            safeDiagnosticError(error),
          );
        }),
      ),
    );

  const publish = Effect.fn("publishDeployment")(function* (
    deploymentId: number,
    userId: string,
  ) {
    const image = yield* step(() => getPublication(deploymentId, userId));
    if (!image) return yield* failure(new Error("Publication not found"));
    if (image.status === "published") return;

    function persist(status: "publishing" | "published") {
      return step(() =>
        updatePublication(deploymentId, { status, lastError: null }, userId),
      ).pipe(
        Effect.mapError(() =>
          failure(
            new Error(
              "Registry publication outcome could not be saved. Retry publication to confirm the recorded image.",
            ),
          ),
        ),
      );
    }

    const send = Effect.gen(function* () {
      const docker = yield* step(getDocker);
      yield* step((signal) => publishImage(docker, image, registry, signal));
    }).pipe(
      Effect.mapError((error) =>
        failure(safeDiagnosticError(error, "Registry publication failed")),
      ),
    );

    // On interruption leave publishing unconfirmed. Only a verified manifest
    // can advance the saved record, even if a layer upload already succeeded.
    yield* persist("publishing").pipe(
      Effect.andThen(send),
      Effect.andThen(persist("published")),
      Effect.tapError((error) =>
        step(() =>
          updatePublication(
            deploymentId,
            { status: "failed", lastError: error.message.slice(0, 2000) },
            userId,
          ),
        ).pipe(
          Effect.catch((persistenceError) =>
            Effect.sync(() => {
              console.error(
                "Unable to save publication outcome:",
                safeDiagnosticError(persistenceError),
              );
            }),
          ),
          Effect.andThen(
            Effect.sync(() => console.error(safeDiagnosticError(error))),
          ),
        ),
      ),
    );
  });

  const notFound = (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    error.statusCode === 404;

  const cleanupArtifacts = async (
    docker: Docker,
    deployment: CleanupSnapshot,
    deploymentId: number,
    userId: string,
    targets: DeploymentCleanupArtifact[] = [],
  ): Promise<DeploymentCleanup> => {
    const cleanup: DeploymentCleanup = structuredClone(
      deployment.cleanup ?? { status: "complete", artifacts: [] },
    );
    const persist = async () => {
      cleanup.status = cleanup.artifacts.some(
        (a) => a.status === "pending" || a.status === "failed",
      )
        ? "pending"
        : "complete";
      try {
        await saveDeploymentCleanup(deploymentId, cleanup, userId);
      } catch {
        // Driver errors can embed the entire ledger as SQL parameters. Keep
        // those internals out of persisted diagnostics and subsequent ledgers.
        throw new Error("Cleanup outcome could not be saved");
      }
      deployment.cleanup = structuredClone(cleanup);
    };
    for (const target of targets) {
      if (
        !cleanup.artifacts.some(
          (a) => a.id === target.id && a.kind === target.kind,
        )
      )
        cleanup.artifacts.push(target);
    }
    // Durable intent precedes every removal, including the first one. A crash
    // after Docker removes a target is recovered by the target's 404 response.
    try {
      await persist();
    } catch (error) {
      const message = safeDiagnosticError(
        error,
        "Cleanup failed to save removal intent",
      ).message;
      await createDeploymentLogs({
        deploymentId,
        createdBy: userId,
        message,
      }).catch(() => {});
      console.error(message);
      return { ...cleanup, status: "pending" };
    }
    for (const target of cleanup.artifacts) {
      if (target.status === "complete" || target.status === "preserved")
        continue;
      try {
        let details:
          | Docker.ImageInspectInfo
          | Docker.ContainerInspectInfo
          | undefined;
        try {
          details =
            target.kind === "image"
              ? await docker.getImage(target.id).inspect()
              : await docker.getContainer(target.id).inspect();
        } catch (error) {
          if (!notFound(error)) throw error;
        }
        if (details) {
          const labels: Record<string, string> = details.Config?.Labels ?? {};
          if (
            !Object.keys(target.labels).length ||
            Object.entries(target.labels).some(
              ([key, value]) => labels[key] !== value,
            )
          ) {
            throw new Error(
              "Artifact ownership no longer matches; resource preserved",
            );
          }
          if (target.kind === "prior runtime") {
            if (
              target.labels["nmt.app-id"] !== String(deployment.appId) ||
              !target.replacementId ||
              target.replacementId === target.id
            ) {
              throw new Error(
                "Cannot verify superseded runtime ownership; resource preserved",
              );
            }
            const replacement = await docker
              .getContainer(target.replacementId)
              .inspect();
            if (
              !replacement.State.Running ||
              replacement.Config.Labels?.["nmt.app-id"] !==
                String(deployment.appId) ||
              replacement.Config.Labels?.["nmt.deployment-id"] !==
                String(deploymentId)
            ) {
              throw new Error(
                "Replacement is not running with the expected identity; runtime preserved",
              );
            }
          } else if (
            target.labels["nmt.deployment-id"] !== String(deploymentId) ||
            target.labels["nmt.artifact"] !==
              (target.kind === "image"
                ? "image"
                : target.kind === "builder"
                  ? "builder"
                  : "runtime")
          ) {
            throw new Error(
              "Cannot verify deployment artifact ownership; resource preserved",
            );
          }
          const running =
            target.kind === "runtime" &&
            (deployment.status === "success" ||
              (details as Docker.ContainerInspectInfo).State.Running);
          const usedImage =
            target.kind === "image" &&
            (deployment.status === "success" ||
              (await docker.listContainers({ all: true })).some(
                (c) =>
                  c.State === "running" &&
                  c.Labels?.["nmt.app-id"] === String(deployment.appId) &&
                  c.Labels?.["nmt.deployment-id"] === String(deploymentId),
              ));
          if (running || usedImage) {
            // A deployment retry can adopt a once-failed runtime/image. Its
            // earlier failure-cleanup intent must never delete that runtime.
            target.status = "preserved";
          } else {
            try {
              if (target.kind === "image")
                await docker.getImage(target.id).remove();
              else await docker.getContainer(target.id).remove({ force: true });
            } catch (error) {
              if (!notFound(error)) throw error;
            }
            target.status = "complete";
          }
        } else target.status = "complete";
        delete target.error;
        await persist();
      } catch (error) {
        target.status = "failed";
        target.error = safeDiagnosticError(
          error,
          `Cleanup failed for ${target.kind} ${target.id}`,
        ).message;
        console.error(target.error);
        // Status, cleanup and log writes are independent outcomes. A failed
        // acknowledgement leaves the persisted pending intent safe to retry.
        await persist().catch((writeError) =>
          console.error(
            safeDiagnosticError(writeError, "Failed to save cleanup outcome"),
          ),
        );
        await createDeploymentLogs({
          deploymentId,
          createdBy: userId,
          message: target.error,
        }).catch((logError) => console.error(safeDiagnosticError(logError)));
      }
    }
    return cleanup;
  };

  const recoverCleanup = async (
    current: CleanupSnapshot,
    deploymentId: number,
    userId: string,
  ) => {
    const cleanup = await cleanupArtifacts(
      await getCleanupDocker(),
      current,
      deploymentId,
      userId,
    );
    await createDeploymentLogs({
      deploymentId,
      createdBy: userId,
      cleanup: true,
      message:
        cleanup.status === "complete"
          ? "Cleanup complete. Runtime-start outcome unchanged."
          : "Cleanup incomplete; retry cleanup after resolving the removal error. Runtime-start outcome unchanged.",
    });
    return cleanup;
  };

  const deploy = Effect.fn("deploy")(function* (
    userId: string,
    deploymentId: number,
    deployment: DeploymentSnapshot,
    outcome: { started: boolean; unconfirmed: boolean },
  ) {
    if (!deployment.app) {
      return yield* failure(new Error("Application not found"));
    }

    const matches = deployment.app.appDomains.filter(
      (domain) => domain.env === deployment.env,
    );
    const appDomain = matches[0]?.domain;

    if (!appDomain) {
      return yield* failure(new Error("App Domain Not Found"));
    }

    // Imports have one generated name under a platform zone. A custom
    // domain never reaches these Traefik labels or the cleanup rule.
    const labels = appDomain.split(".");
    const zone = labels.slice(1).join(".");
    if (
      matches.length !== 1 ||
      appDomain.length > 253 ||
      !hostedZones.includes(zone) ||
      !/^[a-z]{2,63}$/.test(labels.at(-1) ?? "") ||
      !labels.every((label) =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      )
    ) {
      return yield* failure(new Error("Invalid application domain"));
    }

    const frameworkConfig = deployment.app.frameworkConfig;

    if (!frameworkConfig) {
      return yield* failure(new Error("Framework configuration not found"));
    }

    const appName = deployment.app?.appName ?? "application";
    const scope = { deploymentId, userId };

    const appPort = frameworkConfig.port;
    const installCommand = frameworkConfig.installCommand;
    const buildCommand = frameworkConfig.buildCommand;
    const startCommand = frameworkConfig.startCommand;

    const githubUserName = registry.username.toLowerCase();

    const docker = yield* step(getDocker);

    const repository = `${registry.server ?? "ghcr.io"}/${githubUserName}/${deploymentId}`;
    const imageName = `${repository}:${deploymentId}`;

    let builderContainer: Docker.Container | undefined;

    let committedImageId: string | undefined;

    let deploymentContainer: import("dockerode").Container | undefined;

    // Once a start is recorded, recovery may confirm it and finish cleanup.
    // A stopped or missing replacement needs a new owner operation.
    const start = (container: Docker.Container) =>
      step(async (signal) => {
        try {
          await container.start({ abortSignal: signal });
        } catch (error) {
          // A transport loss can follow acceptance. Keep the exact runtime,
          // image and previous service until inspection can resolve the start.
          if (typeof error !== "object" || !error || !("statusCode" in error)) {
            outcome.unconfirmed = true;
            throw new Error(
              "Runtime start unconfirmed. Retry this deployment to inspect the recorded container.",
            );
          }
          throw safeDiagnosticError(error, "Start application");
        }
        outcome.started = true;
      });
    // Numeric imports predate service bindings. An old image or runtime may
    // still print a project value, so redact it without granting it to code.
    const projectId = deployment.app.projectId;
    yield* step(() =>
      registerLegacyDiagnostics(projectId, deployment.env, userId),
    );

    const finishRuntime = async (container: Docker.Container) => {
      await updateDeployment({ id: deploymentId, status: "success" }, userId);
      const startMessage = `Container started for ${appName} at ${appDomain}. Application readiness has not been checked.`;
      await createDeploymentLogs({
        deploymentId,
        message: startMessage,
        createdBy: userId,
      });
      console.log(startMessage);
      if (!committedImageId)
        throw new Error("Started runtime image identity unavailable");
      await recordPublication(
        { deploymentId, imageName, imageId: committedImageId },
        userId,
      );
      const oldContainers = await getDeploymentContainers(
        docker,
        deployment.appId,
        deploymentId,
        appDomain,
      );
      // Replacement retirement and cleanup recovery share this app's lock.
      const targets: DeploymentCleanupArtifact[] = oldContainers.map((old) => ({
        id: old.Id,
        kind: "prior runtime",
        labels: Object.fromEntries(
          Object.entries(old.Labels ?? {}).filter(([key]) =>
            key.startsWith("nmt."),
          ),
        ),
        replacementId: container.id,
        status: "pending",
      }));
      if (builderContainer)
        targets.push({
          id: builderContainer.id,
          kind: "builder",
          labels: {
            "nmt.deployment-id": String(deploymentId),
            "nmt.artifact": "builder",
          },
          status: "pending",
        });
      if (
        (
          await cleanupArtifacts(
            docker,
            deployment,
            deploymentId,
            userId,
            targets,
          )
        ).status === "pending"
      ) {
        throw new Error(
          "Artifact cleanup incomplete; retry cleanup without redeploying",
        );
      }
      // Seal the operation only after all retryable execution work succeeds.
      // Publication has its own recovery path and never reauthorizes execution.
      await updateDeployment(
        { id: deploymentId, status: "success", executionComplete: true },
        userId,
      );
      return { docker, container };
    };

    yield* Effect.addFinalizer(() =>
      step(async () => {
        /*
         * Before replacement start, release only this attempt's acquired handles.
         * After start, retain recoverable artifacts even if persistence fails.
         */
        if (!outcome.started && !outcome.unconfirmed) {
          const targets: DeploymentCleanupArtifact[] = [];
          if (deploymentContainer)
            targets.push({
              id: deploymentContainer.id,
              kind: "runtime",
              labels: {
                "nmt.app-id": String(deployment.appId),
                "nmt.deployment-id": String(deploymentId),
                "nmt.artifact": "runtime",
              },
              status: "pending",
            });
          if (builderContainer)
            targets.push({
              id: builderContainer.id,
              kind: "builder",
              labels: {
                "nmt.deployment-id": String(deploymentId),
                "nmt.artifact": "builder",
              },
              status: "pending",
            });
          if (committedImageId)
            targets.push({
              id: committedImageId,
              kind: "image",
              labels: {
                "nmt.deployment-id": String(deploymentId),
                "nmt.artifact": "image",
              },
              status: "pending",
            });
          if (targets.length)
            await cleanupArtifacts(
              docker,
              deployment,
              deploymentId,
              userId,
              targets,
            );
        }
      }).pipe(
        Effect.catch(() => Effect.logWarning("Deployment cleanup pending.")),
      ),
    );

    const artifacts = yield* step(() => docker.listContainers({ all: true }));
    const builder = artifacts.find(
      (container) =>
        container.Names.includes(`/builder-${deploymentId}`) &&
        container.Labels?.["nmt.deployment-id"] === String(deploymentId) &&
        container.Labels?.["nmt.artifact"] === "builder",
    );
    if (builder) builderContainer = docker.getContainer(builder.Id);
    const existing = artifacts.find((container) =>
      container.Names.includes(`/${deploymentContainerName(deploymentId)}`),
    );
    if (existing) {
      if (
        existing.Labels?.["nmt.deployment-id"] !== String(deploymentId) ||
        existing.Labels?.["nmt.app-id"] !== String(deployment.appId)
      ) {
        return yield* failure(
          new Error("Runtime name belongs to an unidentified deployment"),
        );
      }
      const container = docker.getContainer(existing.Id);
      // A failed inspection does not transfer cleanup ownership of a runtime
      // that may already be serving traffic.
      const details = yield* step(() => container.inspect());
      if (outcome.started && !details.State.Running) {
        return yield* failure(
          new Error("Recorded runtime is no longer running"),
        );
      }
      deploymentContainer = container;
      committedImageId = details.Image;
      if (!details.State.Running) yield* start(container);
      outcome.started = true;
      return yield* step(() => finishRuntime(container));
    }
    if (outcome.started) {
      return yield* failure(new Error("Recorded runtime is missing"));
    }
    const image = yield* step(async () => {
      try {
        return await docker.getImage(imageName).inspect();
      } catch (error) {
        if (!notFound(error)) throw error;
      }
    });
    if (image) {
      if (
        image.Config?.Labels?.["nmt.deployment-id"] !== String(deploymentId) ||
        image.Config?.Labels?.["nmt.artifact"] !== "image"
      ) {
        return yield* failure(
          new Error("Image name belongs to an unidentified deployment"),
        );
      }
      committedImageId = image.Id;
    }
    if (!committedImageId) {
      // A partial build is not a reusable filesystem. Rebuild from the recorded
      // revision, removing only the builder identified as this deployment's.
      if (builderContainer) {
        const partial = builderContainer;
        yield* step(() => partial.remove({ force: true }));
        builderContainer = undefined;
      }

      const acquired = yield* step((signal) =>
        createBuilderContainer({ ...scope, signal }, (container) => {
          // Own the handle even if preparation never returns successfully.
          builderContainer = container;
        }),
      );
      builderContainer = acquired;
      const log = (message: string) =>
        step(() =>
          createDeploymentLogs({
            deploymentId,
            message,
            createdBy: userId,
          }),
        );
      const stage = (status: DeploymentStatus) =>
        step(() => updateDeployment({ id: deploymentId, status }, userId));
      const run = (
        command: string[],
        directory: string | undefined,
        label: string,
      ) =>
        step((signal) =>
          executeCommand(
            acquired,
            command,
            { ...scope, signal },
            directory,
            label,
          ),
        );

      yield* stage("cloning");
      yield* log(`Cloning repository for ${appName}...`);
      const source = yield* getCloneSource(userId, deployment.repoId);
      yield* step((signal) =>
        cloneRepository(executeCommand, acquired, { ...scope, signal }, source),
      );
      yield* log(`${appName} repository cloned successfully.`);
      yield* run(
        ["sh", "-c", `git checkout --detach ${deployment.commit}`],
        undefined,
        "Checkout commit",
      );
      yield* log(
        `Checked out commit ${deployment.commit.slice(0, 12)} from ${deployment.branch}`,
      );

      const rootDirectory = getRootDirectory(frameworkConfig.rootDirectory);
      yield* stage("installing");
      yield* log("Installing project dependencies...");
      yield* run(
        ["sh", "-c", installCommand],
        rootDirectory,
        "Install dependencies",
      );
      yield* log("Project dependencies installed successfully.");

      yield* stage("building");
      yield* log("Building application...");
      yield* run(
        ["sh", "-c", buildCommand],
        rootDirectory,
        "Build application",
      );
      yield* log("Application built successfully.");
      // Never commit clone credentials, even if earlier commands succeeded.
      yield* run(
        ["rm", "-rf", "--", "/app/.git"],
        "/app",
        "Remove build credentials",
      );
      yield* step(async () => {
        const committedImage = await acquired.commit({
          repo: repository,
          tag: deploymentId.toString(),
          changes: [
            `WORKDIR ${rootDirectory}`,
            `CMD ${JSON.stringify(["sh", "-c", startCommand])}`,
            "LABEL nmt.artifact=image",
          ],
        });

        committedImageId = committedImage.Id;
      });
    }
    yield* step(() =>
      updateDeployment({ id: deploymentId, status: "starting" }, userId),
    );
    yield* step(() =>
      createDeploymentLogs({
        deploymentId,
        message: "Starting application...",
        createdBy: userId,
      }),
    );

    const replacement = yield* step(async () => {
      deploymentContainer = await docker.createContainer({
        name: deploymentContainerName(deploymentId),

        Image: imageName,

        Labels: {
          "traefik.enable": "true",

          "nmt.app-id": String(deployment.appId),

          "nmt.deployment-id": String(deploymentId),
          "nmt.artifact": "runtime",

          [`traefik.http.routers.deployment-${deploymentId}.rule`]: `Host(\`${appDomain}\`)`,

          [`traefik.http.routers.deployment-${deploymentId}.entrypoints`]:
            "web",

          [`traefik.http.services.deployment-${deploymentId}.loadbalancer.server.port`]:
            String(appPort),

          "traefik.docker.network": "app-network",
        },

        ExposedPorts: {
          [`${appPort}/tcp`]: {},
        },

        HostConfig: {
          NetworkMode: "app-network",

          RestartPolicy: {
            Name: "unless-stopped",
          },
        },
      });

      return deploymentContainer;
    });
    yield* start(replacement);
    return yield* step(() => finishRuntime(replacement));
  }, Effect.scoped);

  const publication = (appId: number, deploymentId: number, userId: string) =>
    withAppLock(
      appId,
      Effect.gen(function* () {
        const current = yield* step(() => getDeployment(deploymentId, userId));
        if (!current || current.appId !== appId)
          return yield* failure(new Error("Publication not found"));
        yield* publish(deploymentId, userId);
      }),
    );

  const program = Effect.fn("executeDeployment")(function* (
    request: DeploymentRequest,
  ) {
    registerDiagnosticSecrets(registry.password);
    const { userId, deploymentId, operation } =
      yield* Schema.decodeUnknownEffect(deploymentRequest, {
        onExcessProperty: "error",
      })(request).pipe(
        Effect.mapError(() => failure(new Error("Invalid deployment request"))),
      );

    if (operation === "publish") {
      const image = yield* step(() => getPublication(deploymentId, userId));
      const deployment = yield* step(() => getDeployment(deploymentId, userId));
      if (!image || !deployment)
        return yield* failure(new Error("Publication not found"));
      return yield* publication(deployment.appId, deploymentId, userId);
    }

    // Only the local operator supplies a reader for retired resources.
    const cleanup = operation === "cleanup";
    const lookup = cleanup ? getCleanupTarget : getDeployment;
    const saved = yield* step(() => lookup(deploymentId, userId));
    if (!saved || (cleanup && saved.userId !== userId)) {
      return yield* failure(
        cleanup
          ? new Error("Deployment not found for cleanup owner")
          : new DeploymentNotFoundError(),
      );
    }
    if (cleanup) {
      return yield* withAppLock(
        saved.appId,
        Effect.gen(function* () {
          const current = yield* step(() => lookup(deploymentId, userId));
          if (
            !current ||
            current.userId !== userId ||
            current.appId !== saved.appId
          )
            return yield* failure(
              new Error("Deployment not found for cleanup owner"),
            );
          if (!current.cleanup)
            return yield* failure(
              new Error(
                "No recorded cleanup; recover deployment execution before retrying cleanup",
              ),
            );
          return yield* step(() =>
            recoverCleanup(current, deploymentId, userId),
          );
        }),
      );
    }

    const reportFailure = async (
      failure: unknown,
      runtimeStarted = false,
    ): Promise<never> => {
      // An ineligible delivery has no authority to mutate this deployment.
      if (failure instanceof DeploymentNotFoundError) {
        throw safeDiagnosticError(failure);
      }
      const error = safeDiagnosticError(
        failure,
        runtimeStarted ? "Runtime started; recovery pending" : undefined,
      );
      console.error(
        `Deployment ${deploymentId} attempt requires recovery:`,
        error,
      );

      try {
        await updateDeployment(
          { id: deploymentId, status: runtimeStarted ? "success" : "failed" },
          userId,
        );
      } catch (statusError) {
        console.error(
          `Failed to save deployment ${deploymentId} outcome:`,
          safeDiagnosticError(statusError),
        );
      }
      // A rejected status write must not suppress an independently writable
      // recovery diagnostic (and vice versa).
      try {
        await createDeploymentLogs({
          deploymentId,
          message: error.message,
          createdBy: userId,
        });
      } catch (logError) {
        console.error(
          `Failed to save deployment ${deploymentId} diagnostic:`,
          safeDiagnosticError(logError),
        );
      }

      // BullMQ owns delivery acknowledgement and retry/backoff.
      throw safeDiagnosticError(error);
    };

    const attempt = Effect.gen(function* () {
      // A failed read cannot establish current ownership or a prior start.
      const current = yield* step(() => getDeployment(deploymentId, userId));
      if (!current || current.appId !== saved.appId)
        return yield* failure(new DeploymentNotFoundError());
      if (!current.canExecute) return;

      const outcome = {
        started: saved.status === "success" || current.status === "success",
        unconfirmed: false,
      };
      const runtime = yield* deploy(
        userId,
        deploymentId,
        current,
        outcome,
      ).pipe(
        Effect.catch((error) =>
          outcome.unconfirmed
            ? Effect.fail(error)
            : step(() => reportFailure(error, outcome.started)),
        ),
      );

      // Start confirmation and retirement have committed. The process, not
      // this BullMQ acknowledgement, owns the remaining independent work.
      yield* streamDeploymentLogs(
        runtime.docker,
        runtime.container,
        deploymentId,
        userId,
      ).pipe(Effect.forkIn(lifetime, { startImmediately: true }));
      yield* publication(current.appId, deploymentId, userId).pipe(
        Effect.ignore,
        Effect.forkIn(lifetime, { startImmediately: true }),
      );
    });
    yield* withAppLock(saved.appId, attempt);
  });

  function execute(request: DeploymentRequest, signal?: AbortSignal) {
    return withDeploymentDiagnostics(() =>
      Effect.runPromise(
        // Closing the executor interrupts all deliveries. A caller cancelling
        // one delivery interrupts and joins just that foreground fiber.
        Effect.acquireUseRelease(
          program(request).pipe(Effect.forkIn(lifetime)),
          (delivery) => Fiber.join(delivery),
          (delivery) => Fiber.interrupt(delivery),
        ),
        { signal },
      ),
    );
  }

  const shutdown = Scope.close(lifetime, Exit.void);
  return Object.assign(execute, {
    shutdown,
    close: () => Effect.runPromise(shutdown),
  });
};
