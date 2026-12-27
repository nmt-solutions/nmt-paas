import process from "node:process";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

// Bundle the independent Distribution server offline. No package install,
// postinstall scripts, service installation or developer registry settings.
const revision = "d70f2ca59cb79dfb691319573b2adba6d73ae9d9";
const expected =
  "186df86f67a89d0698078d6ca2d03e4641c815935cf47239ae28e54428b8b87e";
const archive = await readFile(process.argv[2]);
if (createHash("sha256").update(archive).digest("hex") !== expected)
  throw new Error("Unexpected registry source");
const directory = await mkdtemp(join(tmpdir(), "oci-server-"));
try {
  await writeFile(join(directory, "source.tgz"), archive);
  const root = "registry-" + revision + "/packages";
  execFileSync(
    "tar",
    ["-xf", "source.tgz", root + "/registry-core", root + "/oci"],
    { cwd: directory, windowsHide: true },
  );
  const packages = join(directory, root);
  await build({
    stdin: {
      contents:
        'export { handleRegistryRequest } from "./registry-core/src/registry.ts"; export { createTestRegistry } from "./registry-core/test/memory.ts";',
      resolveDir: packages,
    },
    tsconfigRaw: {},
    alias: {
      "@registry/oci": join(packages, "oci/src/index.ts"),
      valibot: resolve("../../node_modules/valibot/dist/index.mjs"),
    },
    platform: "node",
    format: "esm",
    bundle: true,
    outfile: resolve(".next/oci-server.mjs"),
  });
} finally {
  await rm(directory, { recursive: true, force: true });
}
