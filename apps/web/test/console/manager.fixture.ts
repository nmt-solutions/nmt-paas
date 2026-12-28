import { createHash, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import * as Effect from "effect/Effect";
import { archive, exportImage } from "../release-archive";
import { localRegistry } from "../release-registry";
import { readArchive } from "../../src/services/publication/archive";
import type { ExecutionCommand } from "@repo/api-sdk/node-execution";
import type { PinOperation } from "./release-fixture";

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
    taskExecution: JSON.parse(
      await readFile("src/config/releases.json", "utf8"),
    ).taskExecution,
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
const local: { origin: string; publisher: string; reader: string } | undefined =
  existsSync("registry.json")
    ? JSON.parse(await readFile("registry.json", "utf8"))
    : undefined;
if (local && !/^http:\/\/127\.0\.0\.1:\d+$/.test(local.origin))
  throw new Error();
const broker: typeof import("../../src/services/publication/image-broker") =
  await import(
    pathToFileURL(resolve("src/services/publication/image-broker.ts")).href
  );
const pull = broker.imageBroker({
  async pullBearer() {
    return local?.reader ?? "synthetic-reader";
  },
  async request(input, init) {
    const url = new URL(String(input));
    if (url.origin !== "https://ghcr.io") throw new Error();
    if (!local) {
      if (
        init?.method !== "GET" ||
        new Headers(init.headers).get("Authorization") !==
          "Bearer synthetic-reader"
      )
        throw new Error();
      const digest = url.pathname.split("/").at(-1)!;
      const bytes = url.pathname.includes("/blobs/")
        ? registry.blobs.get(digest)
        : registry.manifests.get(digest);
      if (!bytes) throw new Error();
      return new Response(new Uint8Array(bytes));
    }
    return fetch(local.origin + url.pathname + url.search, init);
  },
});
const routing: typeof import("../../src/services/production") = await import(
  pathToFileURL(resolve("src/services/production.ts")).href
);
let failBuild = false;
let files: Record<string, string> = {};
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
  jobBaseImage: "node@sha256:" + "2".repeat(64),
  async githubAppJwt() {
    return "synthetic-app";
  },
  async registryBearer() {
    return local?.publisher ?? "synthetic-registry";
  },
  async request(input, init) {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("Authorization");
    if (
      url.origin === "https://ghcr.io" &&
      auth === "Bearer " + (local?.publisher ?? "synthetic-registry")
    ) {
      const response = local
        ? await fetch(local.origin + url.pathname + url.search, init)
        : await registry.request(
            url,
            init!.method!,
            init?.body instanceof Uint8Array
              ? Buffer.from(init.body)
              : undefined,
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
      {
        name: "repo/tasks/invoice.ts",
        content:
          'import {task} from "@nmt/jobs"; export const invoice = task({id:"invoice",run(){}})',
      },
      ...Object.entries(files).map(([name, content]) => ({
        name: "repo/" + name,
        content,
      })),
    ]);
    return new Response(new Uint8Array(gzipSync(data)));
  },
  async runScanner(args) {
    const type = args[0] === "fs" ? "dependencies" : "image";
    const path = args.at(-1)!;
    // Trivy reads an OCI layout for images and the service root for source.
    const file = await readFile(
      join(path, type === "image" ? "index.json" : "index"),
    );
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
});

const solve: import("../../src/services/publication/manager").Solve = async ({
  output,
  context,
  secrets,
  signal,
}) => {
  secretPath = secrets;
  mounted = await readdir(secrets);
  const input = mounted.includes("INSTALL_TOKEN")
    ? await readFile(join(secrets, "INSTALL_TOKEN"))
    : Buffer.alloc(0);
  digest = createHash("sha256").update(input).digest("hex");
  if (failBuild) throw new Error();
  let discovery: Buffer | undefined;
  const inventory = join(context, "modules.json");
  if (existsSync(inventory)) {
    // Synthetic sources only. Run the real SDK in a separate process
    // without the management environment, filesystem or network access.
    const sdk = fileURLToPath(
      new URL("../../../../packages/jobs/dist/", import.meta.url),
    );
    const sourceRoot = join(context, "source");
    const report = join(output, "tasks.json");
    await promisify(execFile)(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=" + context,
        "--allow-fs-read=" + sdk,
        "--allow-fs-read=" +
          fileURLToPath(
            new URL("../../../../packages/jobs/package.json", import.meta.url),
          ),
        "--allow-fs-read=" +
          fileURLToPath(new URL("../../../../node_modules", import.meta.url)),
        "--allow-fs-write=" + report,
        join(sdk, "discover.js"),
        inventory,
        report,
      ],
      {
        cwd: sourceRoot,
        env: { NODE_ENV: "test" },
        signal,
        timeout: 10000,
        windowsHide: true,
      },
    );
    discovery = await readFile(report);
  }
  await exportImage(
    output,
    await readFile(join(context, "source/index"), "utf8"),
    retainInput ? { target: "layer", value: input } : undefined,
    discovery,
  );
  input.fill(0);
};

process.send!("ready");
process.once("disconnect", async () => {
  await Effect.runPromise(manager.close);
  process.exit(0);
});
process.on(
  "message",
  async (
    message:
      | "continue"
      | {
          id: string;
          pull?: { publicKey: string; otherKey: string };
          verifyRuntime?: { publicKey: string; digest: string };
          operation?: PinOperation;
          files?: Record<string, string>;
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
    if (message.verifyRuntime) {
      const { publicKey, digest } = message.verifyRuntime;
      const {
        withGuestInputs,
        SecretRoot,
      }: typeof import("../../src/services/scoped-secrets") = await import(
        pathToFileURL(resolve("src/services/scoped-secrets.ts")).href
      );
      const {
        SecretCustody,
      }: typeof import("../../src/services/secret-custody") = await import(
        pathToFileURL(resolve("src/services/secret-custody.ts")).href
      );
      let matched = false;
      let buffer: Buffer | undefined;
      const handoff = withGuestInputs(scope, publicKey, async (inputs) => {
        buffer = inputs.get("SERVER_KEY");
        matched =
          inputs.size === 1 &&
          !!buffer &&
          createHash("sha256").update(buffer).digest("hex") === digest;
      }).pipe(
        Effect.provide(SecretRoot.layer),
        Effect.provide(SecretCustody.layer),
      );
      const result = await Effect.runPromiseExit(handoff);
      const runtimeVerified =
        result._tag === "Success" &&
        matched &&
        buffer?.every((byte) => byte === 0);
      process.send!({ id, runtimeVerified });
      return;
    }
    if (message.pull) {
      const { publicKey, otherKey } = message.pull;
      const altered = await Effect.runPromise(
        pull(
          {
            ...scope,
            release: { ...scope.release!, image: "sha256:" + "c".repeat(64) },
          },
          publicKey,
        ),
      );
      const wrongNode = await Effect.runPromise(
        pull({ ...scope, nodeId: crypto.randomUUID() }, publicKey),
      );
      const wrongPeer = await Effect.runPromise(pull(scope, otherKey));
      const image = await Effect.runPromise(pull(scope, publicKey));
      if (altered || wrongNode || wrongPeer || !image) {
        process.send!({ id, failure: "Image unavailable" });
        return;
      }
      const manifest = JSON.parse(image.manifest.toString());
      const layer = image.blobs.get(manifest.layers.at(-1).digest)!;
      const content = readArchive(gunzipSync(layer))
        .get("app/output")!
        .data.toString();
      process.send!({ id, content });
      return;
    }
    if (message.operation) {
      const operation = message.operation;
      const rollback = new Error("Rollback");
      try {
        const { database } = await import("@repo/database");
        const jobs: typeof import("../../src/services/task-release-pins") =
          await import(
            pathToFileURL(resolve("src/services/task-release-pins.ts")).href
          );
        const pin = await database.transaction(async (tx) => {
          if (operation.action === "read") {
            return Effect.runPromise(jobs.readTaskRelease(tx, operation.input));
          }
          const result = await Effect.runPromise(
            jobs.pinTaskRelease(tx, operation.input),
          );
          if (operation.action === "rollback") throw rollback;
          return result;
        });
        process.send!({ id, pin });
      } catch (error) {
        const failure =
          error instanceof Error && "reason" in error
            ? error.reason
            : error instanceof Error
              ? error.name
              : "Unknown";
        process.send!({
          id,
          failure: error === rollback ? "Rollback" : failure,
        });
      }
      return;
    }
    if (message.route) {
      const target = await Effect.runPromise(
        routing.productionTarget(message.route),
      );
      process.send!({ id, target });
      return;
    }
    scanFailure = message.scanFailure;
    if (context) {
      files = message.files ?? {};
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
      manager.build({ ...scope, storageBytes: scope.storageBytes + 1 }, solve),
    );
    const alteredDenied = altered === null && before === secretPath;
    const publication = await Effect.runPromise(manager.build(scope, solve));
    const deliveredPath = secretPath;
    const replay =
      publication && (await Effect.runPromise(manager.build(scope, solve)));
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
    if (!publication || local) {
      process.send!({ id, publication, ...observations });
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
