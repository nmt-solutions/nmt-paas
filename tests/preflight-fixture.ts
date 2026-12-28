import type { IncomingMessage, ServerResponse } from "node:http";
import {
  generateKeyPairSync,
  sign,
  randomUUID,
  randomBytes,
} from "node:crypto";

// Independent disposable node identity. Never use the management signing key here.
export function testNode() {
  const key = generateKeyPairSync("ed25519");
  const evidence = {
    ubuntu: "26.04.1",
    kernel: "7.0.0-48-generic",
    architecture: "x86_64",
    cgroupV2: true,
    kvm: true,
    runtime: true,
    stack:
      "containerd 2.4.2 / Kata 4.3.1 runtime-rs / bundled-qemu 11.0.1 / BuildKit 0.34.2 / Node 26.13.0 / PostgreSQL 18.6",
    bundleDigest: "3".repeat(64),
    storage: true,
    network: true,
    cpuMillicores: 8000,
    memoryBytes: 20_000_000_000,
    memoryAvailableBytes: 19_000_000_000,
    diskBytes: 100_000_000_000,
    diskAvailableBytes: 80_000_000_000,
  };
  type Guest = import("@repo/api-sdk/node-execution").ExecutionCommand & {
    bootId: string;
    credentialId: string;
  };
  const vms = new Map<string, Guest>();
  const runningSince = new Map<string, number>();
  const durations = new Map<string, number>();
  return {
    challenge(req: IncomingMessage, res: ServerResponse) {
      if (req.method !== "HEAD") return false;
      const id = randomUUID();
      res.setHeader("NMT-Challenge", id);
      this.authenticate(req, res, id);
      res.writeHead(204).end();
      return true;
    },
    authenticate(req: IncomingMessage, res: ServerResponse, id: string) {
      const nonce = req.headers["nmt-nonce"];
      const path = "originalUrl" in req ? req.originalUrl : req.url;
      const message = ["nmt-peer-v1", nonce, id, path].join("\n");
      const proof = sign(null, Buffer.from(message), key.privateKey);
      res.setHeader("NMT-Peer", proof.toString("base64url"));
    },
    images: new Map<string, Buffer>(),
    vms,
    durations,
    startedAt(_scope: import("@repo/api-sdk/node-execution").ExecutionCommand) {
      return Date.now();
    },
    elapsed(
      _scope: import("@repo/api-sdk/node-execution").ExecutionCommand,
      ms: number,
    ) {
      return ms;
    },
    runningMs(scope: import("@repo/api-sdk/node-execution").ExecutionCommand) {
      const began = runningSince.get(scope.executionId);
      if (began === undefined || scope.action === "start") return 0;
      const end = Math.min(Date.now(), scope.leaseExpiresAt, scope.expiresAt);
      return this.elapsed(scope, Math.max(0, end - began));
    },
    failure: null as null | "lost-start" | "lost-stop" | "limits",
    execute(scope: import("@repo/api-sdk/node-execution").ExecutionCommand) {
      const id = scope.executionId;
      if (scope.action === "start" && !vms.has(id)) {
        if (
          durations.has(id) ||
          [...vms.values()].some((vm) => vm.volumeId === scope.volumeId)
        ) {
          return null;
        }
        vms.set(id, {
          ...scope,
          bootId: randomUUID(),
          credentialId: randomBytes(32).toString("hex"),
        });
      }
      if (scope.action === "stop") vms.delete(id);
      if (this.failure === "limits") vms.delete(id);
      const guest = vms.get(id);
      if (scope.postgres || scope.release) {
        if (guest && !runningSince.has(id)) {
          // The guest clock can lag the issuer. Only time inside the signed
          // interval can appear in a valid running-time observation.
          runningSince.set(id, Math.max(scope.issuedAt, this.startedAt(scope)));
        } else if (!guest && !durations.has(id)) {
          durations.set(id, this.runningMs(scope));
        }
      }
      const observation = guest
        ? {
            state: "running",
            bootId: guest.bootId,
            credentialId: guest.credentialId,
          }
        : {
            state: this.failure === "limits" ? "failed" : "stopped",
            cleaned: true,
            runningMs: durations.get(id),
            retainedVolumeId:
              scope.postgres ||
              (scope.release?.image &&
                scope.workload !== "task-attempt" &&
                scope.workload !== "customer-hook-attempt")
                ? scope.volumeId
                : undefined,
          };
      return this.attest(scope, observation);
    },
    attest(scope: unknown, observation: unknown) {
      const report = JSON.stringify({ scope, observation });
      const signature = sign(
        null,
        Buffer.from("nmt-execution-v1\n" + report),
        key.privateKey,
      );
      return { report, signature: signature.toString("base64url") };
    },
    publicKey: key.publicKey
      .export({ type: "spki", format: "der" })
      .subarray(-32)
      .toString("hex"),
    evidence,
    bootstrap(scope: unknown, state: string) {
      const report = JSON.stringify({ scope, state });
      const signature = sign(
        null,
        Buffer.from("nmt-bootstrap-v1\n" + report),
        key.privateKey,
      );
      return { report, signature: signature.toString("base64url") };
    },
    sign(scope: unknown) {
      const report = JSON.stringify({ scope, evidence });
      const signature = sign(
        null,
        Buffer.from("nmt-preflight-v1\n" + report),
        key.privateKey,
      );
      return { report, signature: signature.toString("base64url") };
    },
  };
}
