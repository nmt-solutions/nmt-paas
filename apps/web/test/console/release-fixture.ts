import { generateKeyPairSync, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { execFile, fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import type { ProductionLookup } from "../../src/services/hosted-ingress";
import type { Execution } from "@repo/database/schema";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import type { testNode } from "../../../../tests/preflight-fixture";
import type {
  PinRequest,
  RunTarget,
  PinnedTask,
} from "../../src/services/task-release-pins";

export type PinOperation =
  | { action: "pin" | "rollback"; input: PinRequest }
  | { action: "read"; input: RunTarget };

type Reply = {
  runtimeVerified?: boolean;
  pin?: PinnedTask | null;
  failure?: string;
  target?: {
    executionId: string;
    generation: number;
    releaseId: string;
    image: string;
    port: number;
  };
  sentManifest: boolean;
  alteredDenied: boolean;
  replayed: boolean;
  isolated: boolean;
  id: string;
  signature?: string;
  publication?: Execution["publication"];
  content?: string;
  mounted: string[];
  digest: string;
  removed: boolean;
};

export function releaseFixture(primary: ReturnType<typeof testNode>) {
  const client = generateKeyPairSync("ed25519");
  const images = primary.images;
  const outputs = new Map<string, Buffer>();
  const assigned = new Set<string>();
  const completed = new Map<string, Reply>();
  const sources = new Map<string, Record<string, string>>();
  let manager: ChildProcess;
  let directory: string;
  let digest = "";
  async function request(payload: object) {
    const id = randomUUID();
    return new Promise<Reply>((resolve) => {
      const response = (reply: Reply) => {
        if (reply.id !== id) return;
        manager.off("message", response);
        resolve(reply);
      };
      manager.on("message", response);
      manager.send({ id, ...payload });
    });
  }
  const productionTarget: ProductionLookup = (scope) =>
    Effect.tryPromise(async () => {
      const { target } = await request({ route: scope });
      return target ?? null;
    });
  return {
    signingKey: client.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
    verificationKey: client.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    url: "",
    digest: "",
    failBuild: false,
    files: {} as Record<string, string>,
    failServiceStart: false,
    starting: "",
    beforeReady: undefined as
      | ((scope: ExecutionCommand) => Promise<void>)
      | undefined,
    holdBuild: false,
    failPublication: false,
    scanFailure: null as "dependencies" | "image" | null,
    retainInput: false,
    afterBlobCheck: undefined as (() => Promise<void>) | undefined,
    sentManifest: false,
    removed: false,
    alteredDenied: false,
    replayed: false,
    isolated: false,
    mounted: [] as string[],
    inputMatches: (expected: string) => digest === expected,
    registry: false,
    async connect(dir: string, env: Record<string, string>) {
      directory = dir;
      manager = fork(new URL("./manager.fixture.ts", import.meta.url), [], {
        cwd: dir,
        execArgv: [
          "--import",
          pathToFileURL(resolve("tests/server-only.mjs")).href,
          "--import",
          "tsx",
        ],
        env: {
          ...env,
          NODE_ENV: "test",
          TEMP: dir,
          HOME: dir,
        },
      });
      await Promise.race([
        once(manager, "message"),
        once(manager, "exit").then(() => {
          throw new Error("Private broker exited");
        }),
      ]);
      manager.on("message", async (message) => {
        if (message !== "checked-blob") return;
        await this.afterBlobCheck?.();
        manager.send("continue");
      });
      return async () => {
        if (!manager.connected) return;
        const exited = once(manager, "exit");
        manager.disconnect();
        await exited;
      };
    },
    async context(input: object) {
      if ("release" in input)
        sources.set((input.release as { id: string }).id, { ...this.files });
      const { signature } = await request({
        context: input,
        files: this.files,
        scanFailure: this.scanFailure,
      });
      return signature ? { signature } : null;
    },
    productionTarget,
    assigned,
    taskDependencyDown: false,
    verifyRuntime: "",
    runtimeVerified: false,
    orderBackend: undefined as
      | { serviceId: string; read: () => Promise<unknown> }
      | undefined,
    deferTaskResults: false,
    loseTaskReply: false,
    beforeTaskReply: undefined as (() => Promise<void>) | undefined,
    beforeTaskStop: undefined as (() => Promise<void>) | undefined,
    async taskChannel(
      {
        scope,
        bootId,
        credentialId,
        assignment,
      }: {
        scope: ExecutionCommand;
        bootId: string;
        credentialId: string;
        assignment?: string;
      },
      node = primary,
    ) {
      const guest = node.vms.get(scope.executionId);
      if (
        !guest ||
        guest.bootId !== bootId ||
        guest.credentialId !== credentialId ||
        !guest.release ||
        guest.requestId !== scope.requestId ||
        guest.generation !== scope.generation
      )
        throw new Error("Stale task");
      if (!assignment) {
        if (this.deferTaskResults) return;
        return outputs.get(guest.executionId);
      }
      if (assigned.has(guest.executionId))
        throw new Error("Repeated assignment");
      assigned.add(guest.executionId);
      const root = join(directory, "guest-" + guest.executionId);
      const sdk = resolve("../../packages/jobs");
      const modules = resolve("../../node_modules");
      const input = Buffer.from(assignment, "base64");
      const job = JSON.parse(input.toString("utf8"));
      const source = sources.get(guest.release.id)?.[job.module];
      if (!source || job.module !== "tasks/greet.ts")
        throw new Error("Missing fixture task");
      try {
        await mkdir(join(root, "tasks"), { recursive: true });
        await writeFile(join(root, job.module), source);
        if (this.taskDependencyDown) await writeFile(join(root, "offline"), "");
        await writeFile(join(root, "input"), input);
        const output = join(root, "output");
        await promisify(execFile)(
          process.execPath,
          [
            "--permission",
            "--allow-fs-read=" + root,
            "--allow-fs-read=" + sdk,
            "--allow-fs-read=" + modules,
            "--allow-fs-write=" + output,
            join(sdk, "dist/execute.js"),
            "input",
            "output",
          ],
          {
            cwd: root,
            env: { NODE_ENV: "test" },
            timeout: 10000,
            windowsHide: true,
          },
        );
        outputs.set(scope.executionId, await readFile(output));
        if (this.loseTaskReply) throw new Error("Assignment reply lost");
        if (this.beforeTaskReply) {
          const reply = outputs.get(scope.executionId);
          await this.beforeTaskReply();
          return reply;
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    async taskRelease(operation: PinOperation) {
      const reply = await request({ operation });
      if (reply.failure) throw new Error(reply.failure);
      return reply.pin;
    },
    async retainedData(guest: ExecutionCommand) {
      const file = resolve(
        directory,
        `fixture-${guest.serviceId}-${guest.volumeId}.data`,
      );
      return readFile(file, "utf8");
    },
    async result(serviceId: string | null, data: boolean, marker?: unknown) {
      for (const guest of primary.vms.values()) {
        if (serviceId && guest.serviceId !== serviceId) continue;
        if (!guest.release?.image) continue;
        const { target } = await request({ route: guest });
        if (
          target?.executionId === guest.executionId &&
          target.generation === guest.generation &&
          target.releaseId === guest.release.id &&
          target.port === guest.release.port &&
          target.image === guest.release.image &&
          primary.vms.has(guest.executionId)
        ) {
          if (!data) {
            const content = images.get(guest.release.image);
            const backend = this.orderBackend;
            if (!backend || backend.serviceId !== guest.serviceId)
              return content;
            // Only the fixed test adapter can read SQL. Never interpret source as code.
            if (content?.toString() !== "fixture:orders") return;
            const order = await backend.read().catch(() => undefined);
            if (!order || !primary.vms.has(guest.executionId)) return;
            const active = await request({ route: guest });
            if (
              active.target?.executionId !== guest.executionId ||
              active.target.generation !== guest.generation ||
              active.target.releaseId !== guest.release.id ||
              active.target.image !== guest.release.image ||
              active.target.port !== guest.release.port
            )
              return;
            return Buffer.from(JSON.stringify(order));
          }
          const file = resolve(
            directory,
            `fixture-${guest.serviceId}-${guest.volumeId}.data`,
          );
          if (typeof marker === "string" && /^[a-f0-9-]{36}$/.test(marker)) {
            await writeFile(file, marker);
          }
          return readFile(file).catch(() => undefined);
        }
      }
    },
    async execute(scope: ExecutionCommand, node = primary) {
      const images = node.images;
      const release = scope.release!;
      const id = scope.executionId;
      if (scope.action === "stop") {
        if (scope.workload === "task-attempt") await this.beforeTaskStop?.();
        outputs.delete(id);
        return node.execute(scope);
      }
      if (
        release.image &&
        scope.action === "start" &&
        (this.registry || node !== primary)
      ) {
        // The trusted side of the tunnel identifies the listener separately
        // from the command it presents. A different node can copy a command.
        const { content } = await request({
          pull: {
            publicKey: node.publicKey,
            otherKey: node === primary ? "0".repeat(64) : primary.publicKey,
          },
          scope,
        });
        if (!content) return null;
        images.set(release.image, Buffer.from(content));
      }
      if (release.image && !images.has(release.image)) return null;
      if (release.image && scope.action === "start" && this.verifyRuntime) {
        const reply = await request({
          scope,
          verifyRuntime: {
            publicKey: node.publicKey,
            digest: this.verifyRuntime,
          },
        });
        this.verifyRuntime = "";
        this.runtimeVerified = reply.runtimeVerified === true;
        if (!this.runtimeVerified) return null;
      }
      if (release.image && scope.action === "start" && this.failServiceStart) {
        node.failure = "limits";
      }
      const reply = node.execute(scope);
      const guest = node.vms.get(id);
      if (!guest) return reply;
      if (scope.workload === "build") {
        if (scope.action === "start") {
          const result = await request({
            scope,
            failBuild: this.failBuild,
            failPublication: this.failPublication,
            scanFailure: this.scanFailure,
            retainInput: this.retainInput,
          });
          this.mounted = result.mounted;
          this.sentManifest = result.sentManifest;
          this.alteredDenied = result.alteredDenied;
          this.replayed = result.replayed;
          this.isolated = result.isolated;
          this.removed = result.removed;
          digest = result.digest;
          if (!result.publication) {
            node.execute({ ...scope, action: "stop" });
            return node.attest(scope, {
              state: "failed",
              cleaned: true,
              runningMs: node.durations.get(id),
            });
          }
          completed.set(id, result);
        } else if (completed.has(id) && !this.holdBuild) {
          const result = completed.get(id)!;
          node.execute({ ...scope, action: "stop" });
          this.digest = result.publication!.image;
          if (result.content)
            images.set(this.digest, Buffer.from(result.content));
          return node.attest(scope, {
            state: "stopped",
            cleaned: true,
            runningMs: node.durations.get(id),
            publication: result.publication,
          });
        }
      }
      if (!node.vms.has(id)) return null;
      if (release.image && scope.action === "start")
        await this.beforeReady?.(scope);
      return node.attest(scope, {
        state: "running",
        runningMs: node.runningMs(scope),
        bootId: guest.bootId,
        credentialId: guest.credentialId,
        stage: release.image
          ? this.starting === release.commit
            ? "starting"
            : "ready"
          : "solving",
        image: release.image,
      });
    },
  };
}
