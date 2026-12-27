import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { App } from "octokit";
import { releaseBrokerServer } from "../../apps/api/src/router/v1/release-broker.router";
import { releasesEnabled } from "../../apps/web/src/services/release-policy";
import settings from "../../apps/web/src/config/releases.json";
import { checkConnections } from "./connections.mjs";

const port = 18083;
const appId = 3693080;

function credential(name) {
  return readFileSync(
    join(process.env.CREDENTIALS_DIRECTORY, name),
    "utf8",
  ).trim();
}

function privateKey(name, expected) {
  const key = createPrivateKey(credential(name));
  const pin = createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  if (key.asymmetricKeyType !== "ed25519" || (expected && pin !== expected)) {
    throw Error("Unexpected management key");
  }
  return key;
}

async function githubSigner() {
  const app = new App({ appId, privateKey: credential("github.pem") });
  const jwt = async () => (await app.octokit.auth({ type: "app" })).token;
  const response = await fetch("https://api.github.com/app", {
    headers: {
      Authorization: "Bearer " + (await jwt()),
      "User-Agent": "nmt-source-broker",
    },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("GitHub unavailable");
  const metadata = await response.json();
  if (
    metadata.id !== appId ||
    metadata.slug !== "nmt-deploy" ||
    !["read", "write"].includes(metadata.permissions?.contents)
  ) {
    throw Error("Wrong GitHub App");
  }
  return jwt;
}

async function checkDatabases() {
  const connections = JSON.parse(credential("database.json"));
  // The shared database package validates both slots. Keep this service on
  // the production role, with no separate development connection.
  const env = {
    DB_ENV: "production",
    BASE_DOMAIN: "nmtsolutions.in",
    PROD_DATABASE_URL: connections.platform,
    DEV_DATABASE_URL: connections.platform,
    CONTROL_AUTHORITY_DATABASE_URL: connections.control,
    SECRET_AUTHORITY_DATABASE_URL: connections.secrets,
  };
  await checkConnections(connections.target, env);
  Object.assign(process.env, env);
  // Verify the management module can load without web login credentials.
  return import("../../apps/web/src/services/publication/private-broker");
}

function checkInventory() {
  const metadata = JSON.parse(
    readFileSync("/var/lib/nmt/trivy/db/metadata.json", "utf8"),
  );
  const updated = Date.parse(metadata.UpdatedAt);
  const now = Date.now();
  if (
    !Number.isFinite(updated) ||
    updated > now ||
    now - updated > 48 * 60 * 60 * 1000
  ) {
    throw Error("Advisory database unavailable");
  }
}

async function start() {
  const verificationKey = credential("broker-client.pub");
  const identity = privateKey("broker-identity.pem");
  if (!releasesEnabled) {
    // Check the actual transport and identity without loading the database,
    // GitHub or publication credentials, or accepting any build context.
    const { server, drain } = releaseBrokerServer(
      verificationKey,
      null,
      identity,
    );
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    return async () => {
      server.close();
      await drain();
    };
  }

  const sourceKey = privateKey("source.pem", settings.sourcePublicKey);
  const publisherKey = privateKey("publisher.pem", settings.publisherPublicKey);
  process.env.SERVICE_SECRET_KEY = credential("service.key");
  process.env.ENV_ENCRYPTION_KEY = credential("legacy.key");
  const { startReleaseBroker } = await checkDatabases();
  checkInventory();
  const githubAppJwt = await githubSigner();
  // The trusted management end of the guest transport supplies scoped image
  // authority and the attachment. No HTTP caller can nominate a build path.
  const file = "/opt/nmt/source/bridge.mjs";
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== 0 || (info.mode & 0o022) !== 0) {
    throw Error("Private build bridge unavailable");
  }
  const { connect } = await import(pathToFileURL(file).href);
  const bridge = await connect();
  for (const operation of [
    "attach",
    "close",
    "publishToken",
    "pullToken",
    "registryRequest",
  ]) {
    if (typeof bridge[operation] !== "function")
      throw Error("Incomplete bridge");
  }
  const broker = await startReleaseBroker({
    port,
    identity,
    verificationKey,
    sourceKey,
    publisherKey,
    githubAppJwt() {
      checkInventory();
      return githubAppJwt();
    },
    attach: (prepare) => bridge.attach(prepare),
    directory: "/run/nmt-source",
    baseImage: bridge.baseImage,
    jobBaseImage: bridge.jobBaseImage,
    registryRequest: bridge.registryRequest,
    registryBearer: (repository, signal) =>
      bridge.publishToken(repository, signal),
    pullBearer: (repository, signal) => bridge.pullToken(repository, signal),
  });
  return async () => {
    await broker.close();
    await bridge.close();
  };
}

async function main() {
  if (process.argv[2] === "--check-keys") {
    const identity = privateKey("broker-identity.pem");
    const source = privateKey("source.pem", settings.sourcePublicKey);
    const publisher = privateKey("publisher.pem", settings.publisherPublicKey);
    if (
      identity.equals(source) ||
      identity.equals(publisher) ||
      source.equals(publisher)
    ) {
      throw Error("Management keys must be distinct");
    }
    checkInventory();
    console.log("Signing identities and advisory freshness verified.");
    return;
  }
  if (process.argv[2] === "--check-databases") {
    await checkDatabases();
    console.log("Source broker database identities verified.");
    return;
  }
  if (process.argv[2] === "--check-github") {
    await githubSigner();
    console.log("Source GitHub App verified.");
    return;
  }
  const close = await start();
  process.once("SIGTERM", () => {
    close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

main().catch(() => {
  console.error("Source broker startup or verification failed.");
  process.exit(1);
});
