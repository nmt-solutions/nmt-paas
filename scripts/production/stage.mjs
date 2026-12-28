import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(
  new URL("../../apps/node-manager/", import.meta.url),
);
const output = process.argv[2];
if (!output || process.argv.length !== 3) {
  throw Error("Provide a new directory for the Linux production candidate.");
}
const destination = resolve(output);
const build = {
  cwd: source,
  env: {
    ...process.env,
    GOOS: "linux",
    GOARCH: "amd64",
    CGO_ENABLED: "0",
    GOWORK: "off",
  },
};
const version = execFileSync("go", ["env", "GOVERSION"], build)
  .toString()
  .trim();
const pinned = readFileSync(join(source, "go.mod"), "utf8").match(
  /^go (\S+)$/m,
)?.[1];
if (version !== "go" + pinned)
  throw Error("Use the Go release in apps/node-manager/go.mod.");

// No source archive, .env files, local keys or preview pairing data travel
// with a production candidate. An incomplete build has no checksum manifest.
mkdirSync(destination, { mode: 0o700 });
const hashes = [];
function compile(name, pkg, test = false, flags = []) {
  const target = join(destination, name);
  const args = test ? ["test", "-c"] : ["build"];
  args.push(
    ...flags,
    "-mod=readonly",
    "-trimpath",
    "-buildvcs=false",
    "-o",
    target,
    pkg,
  );
  execFileSync("go", args, { ...build, stdio: "inherit" });
  const hash = createHash("sha256").update(readFileSync(target)).digest("hex");
  hashes.push(hash + "  " + name);
}

execFileSync("go", ["vet", "-mod=readonly", "./..."], {
  ...build,
  stdio: "inherit",
});
compile("node-manager", ".");
compile("nmt-provisioner", ".", false, ["-tags=nmt_provisioner"]);
compile("nmt-build", "./cmd/nmt-build");
compile("nmt-check", "./cmd/nmt-check");
compile("node-manager.test", ".", true);
compile("nmt-build.test", "./cmd/nmt-build", true);
writeFileSync(join(destination, "SHA256SUMS"), hashes.join("\n") + "\n", {
  flag: "wx",
});
console.log("Prepared Linux amd64 binaries and tests in", destination);
