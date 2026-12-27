import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  baseImage,
  jobBaseImage,
  listener,
  registryAccess,
} from "./bridge.mjs";
import { writeRecipe } from "../../apps/web/src/services/publication/recipe.ts";
import {
  publishManifest,
  pullManifest,
  registryClient,
} from "../../apps/web/src/services/publication/registry";
import {
  inspectOutput,
  scannerLayout,
} from "../../apps/web/src/services/publication/inspection";
import { scanRelease } from "../../apps/web/src/services/publication/scanner";

// This partition is supplied by the administrator after checking that the
// test package does not exist. No request from the host can choose it.
async function roundTrip(partition, measured, signal) {
  if (!/^[a-f0-9]{64}$/.test(partition)) throw Error();
  const repository = "nmt-solutions/service-" + partition;
  const access = registryAccess();
  const writer = registryClient(
    await access.publishToken(repository, signal),
    signal,
    access.registryRequest,
    { partition, role: "publisher" },
  );
  await publishManifest(writer, partition, measured, async () =>
    signal.throwIfAborted(),
  );
  const reader = registryClient(
    await access.pullToken(repository, signal),
    signal,
    access.registryRequest,
    { partition, role: "reader" },
  );
  const copy = await pullManifest(
    reader,
    partition,
    measured.image,
    measured.bytes,
  );
  if (copy.blobs.size !== measured.blobs.size) throw Error();
  console.log("Verified private image by digest", copy.image);
}

// The check accepts no source paths, commands or credentials from the host.
// Its reply is a diagnostic, never a production publication signature.
async function check() {
  const publicKey = (
    await readFile(
      join(process.env.CREDENTIALS_DIRECTORY, "node-receipt.pub"),
      "utf8",
    )
  ).trim();
  const link = listener(publicKey);
  const root = await mkdtemp(join(tmpdir(), "nmt-check-"));
  let started = false;
  let checked = false;
  const lifetime = AbortSignal.timeout(265000);
  try {
    const context = join(root, "context");
    const output = join(root, "output");
    const secrets = join(root, "secrets");
    const marker = Buffer.from(randomBytes(32).toString("hex"));
    await mkdir(context);
    await mkdir(output);
    await mkdir(secrets);
    await writeFile(join(secrets, "NMT_CANARY"), marker, { mode: 0o400 });
    const source = join(context, "source");
    await mkdir(source);
    await writeRecipe(context, {}, { baseImage, jobBaseImage }, ["NMT_CANARY"]);
    const pkg = { name: "private-rehearsal", version: "1.0.0" };
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        ...pkg,
        private: true,
        scripts: { build: "node probe.js", start: "node server.js" },
      }),
    );
    await writeFile(
      join(source, "package-lock.json"),
      JSON.stringify({
        ...pkg,
        lockfileVersion: 3,
        packages: { "": pkg },
      }),
    );
    await writeFile(
      join(source, "probe.js"),
      [
        'const fs = require("node:fs")',
        'if (process.getuid() !== 1000 || !fs.readFileSync("/run/secrets/NMT_CANARY").length) process.exit(1)',
        'if (fs.existsSync("/var/run/docker.sock") || fs.existsSync("/run/containerd/containerd.sock")) process.exit(1)',
        'if (Object.values(require("node:os").networkInterfaces()).flat().some(address => !address.internal)) process.exit(1)',
        `fs.writeFileSync("/app/server.js", 'require("node:http").createServer((req,res)=>res.end("OK")).listen(8080)')`,
      ].join("\n"),
    );
    await link.attach(async (scope, peer) => {
      if (
        started ||
        peer.publicKey !== publicKey ||
        !/^[0-9a-f-]{36}$/.test(scope.executionId)
      )
        throw Error();
      started = true;
      console.log("Accepted private rehearsal");
      await peer.solve({
        context,
        secrets,
        output,
        signal: AbortSignal.any([peer.signal, lifetime]),
      });
      console.log("Received sealed export and cache");
      const measured = await inspectOutput(
        output,
        { archiveLimit: 120000000, unpackedLimit: 1000000000 },
        [marker],
      );
      console.log("Measured image", measured.image, "bytes", measured.bytes);
      const clean = await scanRelease(
        "image",
        await scannerLayout(output, measured),
        lifetime,
      );
      console.log("Offline scanner accepted image", clean);
      if (clean && process.argv[2]) {
        await roundTrip(process.argv[2], measured, lifetime);
      }
      checked = clean;
      return { executionId: scope.executionId, checked };
    });
    console.log("Waiting for one isolated build");
    await link.finished(lifetime);
    if (!checked) throw Error();
  } finally {
    await link.close();
    await rm(root, { force: true, recursive: true });
  }
}
check().catch(() => {
  console.error("Build rehearsal failed");
  process.exitCode = 1;
});
