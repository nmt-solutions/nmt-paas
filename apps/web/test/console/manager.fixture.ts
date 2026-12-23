import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import { archive, exportImage } from "../release-archive";
import { localRegistry } from "../release-registry";
import { readArchive } from "../../src/services/publication/archive";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";

// The disposable broker owns its own signing keys. Only public pins enter
// the temporary console configuration.
if (!/[\\/]\.console-e2e-[^\\/]+[\\/]web$/.test(process.cwd()))
  throw new Error("Expected isolated console");
const source = generateKeyPairSync("ed25519");
const publisher = generateKeyPairSync("ed25519");
const pin = (key: KeyObject) =>
  key.export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
await writeFile(
  "src/config/releases.json",
  JSON.stringify({
    enabled: true,
    sourcePublicKey: pin(source.publicKey),
    publisherPublicKey: pin(publisher.publicKey),
    passed: ["P02", "P03", "P04", "P05", "P06", "P07", "P13", "P14", "P15"],
  }),
);

const implementation: typeof import("../../src/services/publication/manager") =
  await import(
    pathToFileURL(resolve("src/services/publication/manager.ts")).href
  );
const registry = localRegistry();
const routing: typeof import("../../src/services/production") = await import(
  pathToFileURL(resolve("src/services/production.ts")).href
);
let failBuild = false;
let retainInput = false;
let scanFailure: "dependencies" | "image" | null = null;
let mounted: string[] = [];
let secretPath = "";
let resume: (() => void) | undefined;
let checkedBlob = false;
let sentManifest = false;
let digest = "";
const manager = implementation.releaseManager({
  directory: process.cwd(),
  sourceKey: source.privateKey,
  publisherKey: publisher.privateKey,
  baseImage: "node@sha256:" + "1".repeat(64),
  async githubAppJwt() {
    return "synthetic-app";
  },
  async registryBearer() {
    return "synthetic-registry";
  },
  async request(input, init) {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("Authorization");
    if (
      url.origin === "https://ghcr.io" &&
      auth === "Bearer synthetic-registry"
    ) {
      const response = await registry.request(
        url,
        init!.method!,
        init?.body instanceof Uint8Array ? Buffer.from(init.body) : undefined,
      );
      if (init?.method === "HEAD" && !checkedBlob) {
        checkedBlob = true;
        await new Promise<void>((resolve) => {
          resume = resolve;
          process.send!("checked-blob");
        });
      }
      if (init?.method === "PUT" && url.pathname.includes("/manifests/")) {
        sentManifest = true;
      }
      return response;
    }
    if (
      url.href ===
        "https://api.github.com/app/installations/456/access_tokens" &&
      auth === "Bearer synthetic-app"
    ) {
      return Response.json(
        {
          token: "synthetic-repo",
          permissions: { contents: "read" },
          repositories: [{ id: 4567, full_name: "studio/storefront" }],
        },
        { status: 201 },
      );
    }
    const commit = url.pathname.split("/").at(-1)!;
    if (
      url.href ===
        "https://api.github.com/repos/studio/storefront/tarball/" + commit &&
      auth === "Bearer synthetic-repo"
    ) {
      return Response.redirect(
        "https://codeload.github.com/studio/storefront/legacy.tar.gz/" + commit,
      );
    }
    if (url.hostname !== "codeload.github.com" || auth) throw new Error();
    const data = await archive([
      { name: "repo/index", content: "Store at " + commit.slice(0, 8) },
      { name: "repo/apps/web/index", content: "Web at " + commit.slice(0, 8) },
      { name: "repo/apps/api/index", content: "API at " + commit.slice(0, 8) },
    ]);
    return new Response(new Uint8Array(gzipSync(data)));
  },
  async runScanner(args) {
    const type = args[0] === "fs" ? "dependencies" : "image";
    const path = args.at(-1)!;
    const file = await readFile(type === "image" ? path : join(path, "index"));
    if (!file.length) throw new Error();
    return JSON.stringify({
      SchemaVersion: 2,
      Results: [
        {
          Target: "synthetic",
          Packages: [{ Name: "test", Version: "1" }],
          Vulnerabilities:
            scanFailure === type ? [{ Severity: "CRITICAL" }] : [],
        },
      ],
    });
  },
  async solve({ output, context, secrets }) {
    secretPath = secrets;
    mounted = await readdir(secrets);
    const input = await readFile(join(secrets, "INSTALL_TOKEN"));
    digest = createHash("sha256").update(input).digest("hex");
    if (failBuild) throw new Error();
    await exportImage(
      output,
      await readFile(join(context, "source/index"), "utf8"),
      retainInput ? { target: "layer", value: input } : undefined,
    );
    input.fill(0);
  },
});

process.send!("ready");
process.on("disconnect", () => process.exit(0));
process.on(
  "message",
  async (
    message:
      | "continue"
      | {
          id: string;
          context?: Parameters<typeof manager.context>[0];
          route?: Parameters<typeof routing.productionTarget>[0];
          scope: ExecutionCommand;
          failPublication: boolean;
          failBuild: boolean;
          retainInput: boolean;
          scanFailure: typeof scanFailure;
        },
  ) => {
    if (message === "continue") {
      resume?.();
      resume = undefined;
      return;
    }
    const { id, context, scope } = message;
    if (message.route) {
      const target = await Effect.runPromise(
        routing.productionTarget(message.route),
      );
      process.send!({ id, target });
      return;
    }
    scanFailure = message.scanFailure;
    if (context) {
      process.send!({
        id,
        ...(await Effect.runPromise(manager.context(context))),
      });
      return;
    }
    failBuild = message.failBuild;
    checkedBlob = false;
    sentManifest = false;
    retainInput = message.retainInput;
    registry.wrongContent = message.failPublication;
    const before = secretPath;
    const altered = await Effect.runPromise(
      manager.build({ ...scope, storageBytes: scope.storageBytes + 1 }),
    );
    const alteredDenied = altered === null && before === secretPath;
    const publication = await Effect.runPromise(manager.build(scope));
    const deliveredPath = secretPath;
    const replay =
      publication && (await Effect.runPromise(manager.build(scope)));
    const observations = {
      sentManifest,
      alteredDenied,
      replayed:
        !!replay &&
        replay.signature === publication?.signature &&
        deliveredPath === secretPath,
      isolated: deliveredPath !== before && !existsSync(deliveredPath),
      mounted,
      digest,
      removed: !!secretPath && !existsSync(secretPath),
    };
    if (!publication) {
      process.send!({ id, ...observations });
      return;
    }
    const manifest = JSON.parse(
      registry.manifests.get(publication.image)!.toString(),
    );
    const layer = registry.blobs.get(manifest.layers.at(-1).digest)!;
    const content = readArchive(gunzipSync(layer))
      .get("app/output")!
      .data.toString();
    process.send!({ id, publication, content, ...observations });
  },
);
