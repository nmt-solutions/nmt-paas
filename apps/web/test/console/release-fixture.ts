import { generateKeyPairSync, createHash, sign } from "node:crypto";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import type { testNode } from "../../../../tests/preflight-fixture";

// A disposable publisher and content-addressed store. Never execute source.
// The HTTP result comes from the artifact actually assigned to a live fixture VM.
export function releaseFixture(node: ReturnType<typeof testNode>) {
  const key = generateKeyPairSync("ed25519");
  const client = generateKeyPairSync("ed25519");
  const contexts = new Map<string, string>();
  const images = new Map<string, Buffer>();
  const signature = (message: string) =>
    sign(null, Buffer.from(message), key.privateKey).toString("base64url");
  return {
    signingKey: client.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
    verificationKey: client.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    publicKey: key.publicKey
      .export({ type: "spki", format: "der" })
      .subarray(-32)
      .toString("hex"),
    url: "",
    digest: "",
    failBuild: false,
    context(input: { release: NonNullable<ExecutionCommand["release"]> }) {
      const release = input.release;
      contexts.set(release.id, release.commit);
      return {
        signature: signature("nmt-build-context-v1\n" + JSON.stringify(input)),
      };
    },
    result() {
      for (const guest of node.vms.values()) {
        if (guest.release?.image) return images.get(guest.release.image);
      }
    },
    execute(scope: ExecutionCommand) {
      const release = scope.release!;
      const id = scope.executionId;
      if (scope.action === "stop") return node.execute(scope);
      if (contexts.get(release.id) !== release.commit) return null;
      if (scope.workload === "build" && this.failBuild) {
        node.vms.delete(id);
        return node.attest(scope, { state: "failed", cleaned: true });
      }
      if (
        scope.workload === "build" &&
        scope.action !== "start" &&
        node.vms.has(id)
      ) {
        node.vms.delete(id);
        const bytes = Buffer.from("Store at " + release.commit.slice(0, 8));
        this.digest =
          "sha256:" + createHash("sha256").update(bytes).digest("hex");
        images.set(this.digest, bytes);
        const signed = JSON.stringify([
          "nmt-publication-v1",
          scope.ownerId,
          scope.projectId,
          scope.environmentId,
          scope.serviceId,
          release.id,
          release.repoId,
          release.commit,
          release.sourceDigest,
          id,
          scope.generation,
          this.digest,
          bytes.length,
          bytes.length,
        ]);
        return node.attest(scope, {
          state: "stopped",
          cleaned: true,
          publication: {
            image: this.digest,
            bytes: bytes.length,
            unpacked: bytes.length,
            signature: signature(signed),
          },
        });
      }
      if (release.image && !images.has(release.image)) return null;
      const reply = node.execute(scope);
      const guest = node.vms.get(id);
      if (!guest) return reply;
      return node.attest(scope, {
        state: "running",
        bootId: guest.bootId,
        credentialId: guest.credentialId,
        stage: release.image ? "ready" : "solving",
        image: release.image,
      });
    },
  };
}
