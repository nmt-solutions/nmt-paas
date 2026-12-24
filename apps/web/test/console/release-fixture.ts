import { generateKeyPairSync, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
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

export function releaseFixture(node: ReturnType<typeof testNode>) {
  const client = generateKeyPairSync("ed25519");
  const images = new Map<string, Buffer>();
  const completed = new Map<string, Reply>();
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
      const { signature } = await request({
        context: input,
        files: this.files,
        scanFailure: this.scanFailure,
      });
      return signature ? { signature } : null;
    },
    productionTarget,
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
      for (const guest of node.vms.values()) {
        if (serviceId && guest.serviceId !== serviceId) continue;
        if (!guest.release?.image) continue;
        const { target } = await request({ route: guest });
        if (
          target?.executionId === guest.executionId &&
          target.generation === guest.generation &&
          target.releaseId === guest.release.id &&
          target.port === guest.release.port &&
          target.image === guest.release.image &&
          node.vms.has(guest.executionId)
        ) {
          if (!data) return images.get(guest.release.image);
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
    async execute(scope: ExecutionCommand) {
      const release = scope.release!;
      const id = scope.executionId;
      if (scope.action === "stop") return node.execute(scope);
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
          if (!result.publication)
            return node.attest(scope, { state: "failed", cleaned: true });
          completed.set(id, result);
        } else if (node.vms.has(id) && !this.holdBuild) {
          const result = completed.get(id)!;
          node.vms.delete(id);
          this.digest = result.publication!.image;
          images.set(this.digest, Buffer.from(result.content!));
          return node.attest(scope, {
            state: "stopped",
            cleaned: true,
            publication: result.publication,
          });
        }
      }
      if (release.image && !images.has(release.image)) return null;
      if (release.image && scope.action === "start" && this.failServiceStart) {
        node.failure = "limits";
      }
      const reply = node.execute(scope);
      const guest = node.vms.get(id);
      if (!guest) return reply;
      if (release.image && scope.action === "start")
        await this.beforeReady?.(scope);
      return node.attest(scope, {
        state: "running",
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
