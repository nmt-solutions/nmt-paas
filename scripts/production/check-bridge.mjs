import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  baseImage,
  jobBaseImage,
  listener,
  registryAccess,
} from "./bridge.mjs";
import { writeRecipe } from "../../apps/web/src/services/publication/recipe.ts";
import { stageNode } from "../../apps/web/src/services/publication/node-runtime.ts";
import { stagePackages } from "../../apps/web/src/services/publication/npm-packages.ts";
import images from "../../apps/web/src/config/node-images.json" with { type: "json" };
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
import jobs from "../../packages/jobs/package.json" with { type: "json" };

// Only the operator's two local packages are used. The disposable guest
// installs them offline and imports the real SDK during task discovery.
async function jobFixture(source, pkg, version) {
  const dependencies = {};
  const packages = {};
  for (const [name, file, version] of [
    ["@nmt/jobs", "nmt-jobs.tgz", jobs.version],
    ["effect", "effect.tgz", jobs.dependencies.effect],
  ]) {
    const bytes = await readFile(join(__dirname, file));
    await writeFile(join(source, file), bytes, { flag: "wx" });
    const resolved = "file:" + file;
    dependencies[name] = resolved;
    packages["node_modules/" + name] = {
      version,
      resolved,
      integrity:
        "sha512-" + createHash("sha512").update(bytes).digest("base64"),
      ...(name === "@nmt/jobs"
        ? { dependencies: jobs.dependencies, bin: jobs.bin }
        : {}),
    };
  }
  const module = "tasks/check.js";
  await mkdir(join(source, "tasks"));
  await writeFile(
    join(source, module),
    [
      'import { task } from "@nmt/jobs"',
      'import { existsSync } from "node:fs"',
      `if (process.getuid() !== 1000 || process.versions.node !== "${version}") throw Error()`,
      'if (existsSync("/run/secrets/NMT_CANARY")) throw Error()',
      'export const probe = task({ id: "offline-check", run: async () => "ok" })',
      "",
    ].join("\n"),
  );
  pkg.dependencies = dependencies;
  pkg.type = "module";
  return { modules: [module], packages };
}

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
  const job = process.argv[2] === "--job";
  const nodeCheck = process.argv[2] === "--node";
  const guestCheck = process.argv[2] === "--guest";
  const npmCheck = process.argv[2] === "--npm" || guestCheck;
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
  let guestImage;
  let delivered = false;
  const guestClosed = new AbortController();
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
    const pkg = { name: "private-rehearsal", version: "1.0.0" };
    if ((job || nodeCheck || npmCheck) && process.argv[3]) {
      await writeFile(join(source, ".node-version"), process.argv[3]);
    }
    const runtime = await stageNode(context, undefined, lifetime);
    const version = runtime?.version ?? images.defaultVersion;
    console.log("Selected Node.js", version);
    const fixture = job ? await jobFixture(source, pkg, version) : undefined;
    const packages = fixture?.packages ?? {};
    if (npmCheck) {
      pkg.dependencies = { picocolors: "1.1.1" };
      packages["node_modules/picocolors"] = {
        version: "1.1.1",
        resolved:
          "https://registry.npmjs.org/picocolors/-/picocolors-1.1.1.tgz",
        integrity:
          "sha512-xceH2snhtb5M9liqDsmEw56le376mTZkEX/jEb/RxNFyegNul7eNslCXP9FDj/Lcu0X8KEyMceP2ntpaHrDEVA==",
      };
    }
    await writeFile(
      join(source, "package.json"),
      JSON.stringify({
        ...pkg,
        private: true,
        scripts: {
          build: job ? "node probe.cjs" : "node probe.js",
          start: "node server.js",
        },
      }),
    );
    await writeFile(
      join(source, "package-lock.json"),
      JSON.stringify({
        name: pkg.name,
        version: pkg.version,
        lockfileVersion: 3,
        requires: true,
        packages: { "": pkg, ...packages },
      }),
    );
    await writeFile(
      join(source, job ? "probe.cjs" : "probe.js"),
      [
        'const fs = require("node:fs")',
        ...(npmCheck
          ? [
              'if (require("picocolors").createColors(false).green("ok") !== "ok") process.exit(1)',
              'if (!fs.existsSync("/tmp/.npm/_cacache/content-v2/sha512") || fs.existsSync("/nmt/npm")) process.exit(1)',
            ]
          : []),
        `if (process.versions.node !== "${version}") process.exit(1)`,
        'if (process.getuid() !== 1000 || !fs.readFileSync("/run/secrets/NMT_CANARY").length) process.exit(1)',
        'if (fs.existsSync("/var/run/docker.sock") || fs.existsSync("/run/containerd/containerd.sock")) process.exit(1)',
        'if (Object.values(require("node:os").networkInterfaces()).flat().some(address => !address.internal)) process.exit(1)',
        `fs.writeFileSync("/app/server.js", 'require("node:http").createServer((req,res)=>res.end("OK")).listen(8080)')`,
      ].join("\n"),
    );
    if (npmCheck) {
      if (!(await scanRelease("dependencies", source, lifetime))) {
        throw Error("Dependency scan failed");
      }
      console.log("Offline scanner accepted locked dependencies");
    }
    const staged = await stagePackages(context, lifetime);
    if (staged !== npmCheck) throw Error("Unexpected package staging");
    await writeRecipe(
      context,
      {},
      { baseImage, jobBaseImage },
      ["NMT_CANARY"],
      fixture,
      runtime,
      staged,
    );
    await link.attach(async (scope, peer) => {
      // Keep the socket listening between the two connections. Reopening it
      // after clearing the scanner output can lose the host's next request.
      if (guestImage) {
        const image = guestImage;
        guestImage = undefined;
        peer.signal.addEventListener("abort", () => guestClosed.abort(), {
          once: true,
        });
        if (peer.publicKey !== publicKey) throw Error();
        await checkGuest(scope, peer, image, lifetime);
        delivered = true;
        return null;
      }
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
      const archive = await stat(join(output, "export.oci"));
      console.log(
        "Received sealed export and cache. Image bytes",
        archive.size,
      );
      const measured = await inspectOutput(
        output,
        { archiveLimit: 120000000, unpackedLimit: 1000000000 },
        [marker],
        job,
      );
      console.log("Verified image layers and cache");
      if (job) {
        const tasks = measured.discovery?.tasks;
        if (
          tasks?.length !== 1 ||
          tasks[0].module !== fixture.modules[0] ||
          tasks[0].exportName !== "probe" ||
          tasks[0].id !== "offline-check"
        ) {
          throw Error("Task discovery failed");
        }
        console.log("Verified isolated SDK task discovery");
      }
      console.log("Measured image", measured.image, "bytes", measured.bytes);
      const clean = await scanRelease(
        "image",
        await scannerLayout(output, measured),
        lifetime,
      );
      console.log("Offline scanner accepted image", clean);
      if (clean && npmCheck)
        console.log("Verified offline npm install and import");
      if (clean && !job && !nodeCheck && !npmCheck && process.argv[2]) {
        await roundTrip(process.argv[2], measured, lifetime);
      }
      checked = clean;
      if (guestCheck && clean) {
        guestImage = measured;
        console.log("Waiting for one private image transfer");
        return {
          executionId: scope.executionId,
          checked,
          image: measured.image,
        };
      }
      return { executionId: scope.executionId, checked };
    });
    console.log("Waiting for one isolated build");
    await link.finished(lifetime);
    if (!checked) throw Error();
    if (guestCheck) {
      if (!guestClosed.signal.aborted)
        await once(guestClosed.signal, "abort", { signal: lifetime });
      if (!delivered) throw Error();
      console.log("Verified image delivery and sealed synthetic input");
    }
  } finally {
    await link.close();
    await rm(root, { force: true, recursive: true });
  }
}

async function checkGuest(scope, peer, image, lifetime) {
  // This deliberately incomplete command cannot pass production
  // authorization. Only the image from the preceding fixed build is sent.
  if (
    scope.sequence !== 0 ||
    scope.workload !== "backend" ||
    scope.release.image !== image.image
  )
    throw Error();
  const signal = AbortSignal.any([lifetime, peer.signal]);
  const marker = randomBytes(32);
  try {
    await peer.stage(scope, image);
    await peer.seal(scope, new Map([["RUNTIME_CHECK", marker]]), signal);
  } finally {
    marker.fill(0);
  }
}
check().catch(() => {
  console.error("Build rehearsal failed");
  process.exitCode = 1;
});
