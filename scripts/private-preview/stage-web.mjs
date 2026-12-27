import { copyWeb } from "../web-inputs.mjs";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  realpathSync,
} from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const root = resolve(scripts, "../..");
const [pairing, output] = process.argv.slice(2);
if (!pairing || !output)
  throw Error("Expected a public pairing file and a new staging directory.");
const { hostKey, operatorKey, operatorEmailHash } = JSON.parse(
  readFileSync(pairing, "utf8"),
);
function publicKey(key) {
  const value = createPublicKey({
    key: Buffer.from(key, "base64"),
    type: "spki",
    format: "der",
  });
  if (
    value.asymmetricKeyType !== "ed25519" ||
    value.export({ type: "spki", format: "der" }).toString("base64") !== key
  )
    throw Error("Expected a public signing key");
}
publicKey(hostKey);
publicKey(operatorKey);
if (hostKey === operatorKey || !/^[0-9a-f]{64}$/.test(operatorEmailHash))
  throw Error("Invalid pairing");
const destination = resolve(output);
const parent = realpathSync(dirname(destination));
const outside = relative(root, parent);
if (outside === "" || !(outside === ".." || outside.startsWith(".." + sep)))
  throw Error("Stage outside the checkout");
mkdirSync(destination, { mode: 0o700 });

// Drizzle hashes the SQL bytes. Reproduce the original preview ledger across
// Git line-ending settings without accepting any changes to the SQL itself.
const expected = JSON.parse(
  readFileSync(join(scripts, "migration-hashes.json"), "utf8"),
);
function migrationBytes(source, name) {
  const lf = readFileSync(source, "utf8").replaceAll("\r\n", "\n");
  for (const text of [lf, lf.replaceAll("\n", "\r\n")]) {
    if (createHash("sha256").update(text).digest("hex") === expected[name]) {
      return text;
    }
  }
  throw Error("Review changed preview migration " + name);
}
copyWeb(destination, migrationBytes);

// The paired preview uses a dedicated database schema and deployment origin.
// Abort if a change to any of those integration points needs review.
execFileSync(
  "git",
  ["apply", "--whitespace=error", join(scripts, "web-profile.patch")],
  { cwd: destination },
);
const web = join(destination, "apps/web");
function config(name, value) {
  writeFileSync(join(web, name), JSON.stringify(value, null, 2) + "\n");
}
const activation = JSON.parse(
  readFileSync(join(web, "src/config/activation.json"), "utf8"),
);
config("src/config/activation.json", {
  ...activation,
  workos: true,
  privateImports: false,
  publicWorkloads: false,
});
// The paired QA account must never publish into a production bucket.
config("src/config/artifacts.json", { enabled: false, passed: [], bucket: "" });
config("src/config/email.json", {
  enabled: false,
  p17Passed: false,
  signedWebhooks: false,
  sender: null,
  verifiedDomain: null,
  keyDomain: null,
  permission: null,
  keyFingerprint: null,
});
config("src/config/private-host.json", {
  mode: "operator",
  origin: "",
  hostKey,
  operatorKey,
  operatorEmailHash,
});
config("vercel.json", {
  buildCommand: "node readiness.mjs",
  installCommand: "cd ../.. && npm ci --ignore-scripts --no-audit --no-fund",
});
copyFileSync(join(scripts, "schema.sql"), join(web, "private-schema.sql"));
for (const name of ["migration-hashes.json", "preview-migrations.mjs"]) {
  copyFileSync(join(scripts, name), join(web, name));
}
copyFileSync(join(scripts, "web-build.mjs"), join(web, "readiness.mjs"));
console.log("Prepared a private preview build in", destination);
