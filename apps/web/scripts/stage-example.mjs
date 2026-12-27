import { existsSync, writeFileSync } from "node:fs";
import process from "node:process";

// This command belongs only to Vercel's disposable Git checkout. Paired QA
// and production exports replace vercel.json with their own build commands.
if (
  process.env.VERCEL_ENV !== "preview" ||
  !process.env.VERCEL_URL?.endsWith(".vercel.app") ||
  existsSync("release.json") ||
  existsSync("private-schema.sql")
) {
  throw new Error("Use the release workflow for a connected console.");
}

function configure(file, settings) {
  writeFileSync("src/config/" + file, JSON.stringify(settings, null, 2) + "\n");
}

configure("activation.json", {
  workos: false,
  privateImports: false,
  publicWorkloads: false,
});
configure("artifacts.json", { enabled: false, passed: [], bucket: "" });
configure("email.json", {
  enabled: false,
  p17Passed: false,
  signedWebhooks: false,
  sender: null,
  verifiedDomain: null,
  keyDomain: null,
  permission: null,
  keyFingerprint: null,
});

// Even a visitor-only console would otherwise start the recovery worker.
writeFileSync(
  "src/instrumentation.ts",
  "export async function register() {}\nexport async function stopRecovery() {}\n",
);
