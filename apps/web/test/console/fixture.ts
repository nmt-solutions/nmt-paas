import { signingKey } from "../../../../tests/node-credentials.mjs";
import { existingHostFixture } from "../../../../tests/existing-host-fixture";
import { maasFixture } from "./maas";
import { test as base, chromium, expect, type Page } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { QueueEvents } from "bullmq";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { providers } from "./providers";
import { domainRecords } from "./domain-records";
import { ConsoleDatabase } from "./console-database";
import { recoveryFixture } from "./recovery-fixture";
import { taskRedis } from "../task-redis";
import { razorpayFixture } from "./razorpay";
import { artifactBucket } from "./artifact-store";
import { noticeMailbox } from "./notice-mail";
import { ociServer } from "./oci-server";

async function seed(db: PGlite) {
  const migrations = resolve("../../packages/database/database/development");
  for (const directory of (await readdir(migrations)).sort()) {
    await db.exec(
      await readFile(join(migrations, directory, "migration.sql"), "utf8"),
    );
  }
  await db.exec(`
    INSERT INTO "Projects" (id, name, "userId", "createdBy")
    VALUES (1, 'Studio', 'user_owner', 'user_owner'),
           (2, 'Private project', 'user_other', 'user_other');

    INSERT INTO "Apps" (id, "appName", "projectId", "gitProvider", "repoId", "createdBy")
    VALUES (1, 'catalog', 1, 'github', 1, 'user_owner'),
           (2, 'Private service', 2, 'github', 2, 'user_other');

    INSERT INTO "Deployments" (id, "appId", "repoId", branch, commit, status, env, "userId", "createdBy")
    VALUES (11, 1, 1, 'main', 'abcde123', 'success', 'production', 'user_owner', 'user_owner'),
           (12, 1, 1, 'other', 'foreign', 'failed', 'production', 'user_other', 'user_other'),
           (21, 2, 2, 'main', 'private', 'success', 'production', 'user_other', 'user_other');

    INSERT INTO "DeploymentLogs" ("deploymentId", message, "createdBy")
    SELECT 11, 'Build step ' || n, 'builder' FROM generate_series(1, 101) n;
    INSERT INTO "DeploymentLogs" ("deploymentId", message, "createdBy")
    VALUES (21, 'Private output', 'builder');
  `);
}

export interface ConsoleFixture {
  management?: Awaited<ReturnType<typeof recoveryFixture>> & {
    restore: (whileOffline: () => void) => Promise<string>;
  };
  maas?: Awaited<ReturnType<typeof maasFixture>>;
  existingHosts: Awaited<ReturnType<typeof existingHostFixture>>[];
  registry?: Awaited<ReturnType<typeof ociServer>>;
  artifacts?: Awaited<ReturnType<typeof artifactBucket>>;
  payments?: Awaited<ReturnType<typeof razorpayFixture>>;
  mail?: Awaited<ReturnType<typeof noticeMailbox>>;
  webhookSecret: string;
  setBranchHead: (commit: string) => Promise<void>;
  delayCommit: (
    commit: string,
  ) => Promise<{ checking: Promise<unknown>; resume: () => Promise<void> }>;
  origin: string;
  databaseURL: string;
  tasks?: Awaited<ReturnType<typeof taskRedis>>["queue"];
  crashTaskReplica: (runId: string) => Promise<{ name: string; data: string }>;
  disconnectRun: (runId: string) => Promise<void>;
  restart: (options?: { crashWithAdmissionClosed: true }) => Promise<string>;
  activation: { publicWorkloads: boolean };
  db: PGlite;
  custody?: PGlite;
  records?: Map<string, string[]>;
  host: Awaited<ReturnType<typeof providers>>;
}

type ConsoleWorker = {
  consoleApp: ConsoleFixture;
  integrations:
    | "writerRecovery"
    | "controlRecovery"
    | "postgres"
    | "postgresStorage"
    | "postgresIdle"
    | "postgresRetention"
    | "postgresDeletion"
    | "postgresResize"
    | "postgresBackup"
    | "postgresHistory"
    | "postgresRestore"
    | "postgresRestoreFailure"
    | "postgresRestoreTime"
    | "postgresUpgrade"
    | "postgresUpgradeRecovery"
    | "pending"
    | "artifacts"
    | "identity"
    | "emptyFleet"
    | "quotes"
    | "payments"
    | "import"
    | "hardware"
    | "secrets"
    | "kvm"
    | "execution"
    | "recovery"
    | "nodeRecovery"
    | "release"
    | "images"
    | "apply"
    | "jobs"
    | "jobReleases"
    | "taskSubmission"
    | "clients"
    | "appClients"
    | "placement"
    | "taskExecution"
    | "taskInspection"
    | "jobCompatibility"
    | "linkedApi"
    | "serviceCombinations"
    | "firstCustomer"
    | "taskRetries"
    | "taskCheckpoints"
    | "taskCancellation"
    | "taskCleanup"
    | "taskHooks"
    | "usage"
    | "reservations"
    | "suspension"
    | "taskSchedules"
    | "push"
    | "replacement"
    | "lifecycle"
    | "appPlan"
    | "renewalGrace"
    | "postgresPlan"
    | "resize"
    | "apps"
    | "retirement"
    | "bindings"
    | "domains"
    | "provisioning"
    | "existingHosts"
    | "maas"
    | "hostFailure"
    | "capacity";
};

export const test = base.extend<object, ConsoleWorker>({
  channel: existsSync(chromium.executablePath()) ? undefined : "chrome",
  integrations: ["identity", { scope: "worker", option: true }],
  consoleApp: [
    async ({ integrations: journey }, use) => {
      // Each journey needs an independent worker, owner and clock.
      const multipleNodes =
        journey === "placement" || journey === "nodeRecovery";
      const bootstrap =
        journey === "existingHosts" ||
        journey === "hostFailure" ||
        journey === "maas";
      const suite =
        journey === "writerRecovery"
          ? "postgres"
          : journey === "controlRecovery"
            ? "taskExecution"
            : bootstrap
              ? "provisioning"
              : journey === "nodeRecovery"
                ? "postgres"
                : journey === "placement"
                  ? "taskExecution"
                  : journey === "appPlan" || journey === "renewalGrace"
                    ? "resize"
                    : journey === "postgresPlan"
                      ? "postgresResize"
                      : journey;
      // Apply tests have their own owner, registry and node clock.
      const upgrade =
        suite === "postgresUpgrade" || suite === "postgresUpgradeRecovery";
      const postgresSuite =
        suite === "postgres" ||
        suite === "postgresStorage" ||
        suite === "postgresIdle" ||
        suite === "postgresRetention" ||
        suite === "postgresDeletion" ||
        suite === "postgresResize" ||
        suite === "postgresBackup" ||
        suite === "postgresHistory" ||
        suite === "postgresRestore" ||
        suite === "postgresRestoreFailure" ||
        suite === "postgresRestoreTime" ||
        upgrade;
      const mixedProject =
        suite === "serviceCombinations" || suite === "firstCustomer";
      const capacitySuite = postgresSuite || suite === "provisioning";
      const integrations = capacitySuite
        ? "capacity"
        : suite === "images" ||
            suite === "apply" ||
            suite === "jobs" ||
            suite === "jobReleases" ||
            suite === "taskSubmission" ||
            suite === "clients" ||
            suite === "appClients" ||
            suite === "taskExecution" ||
            suite === "taskInspection" ||
            suite === "jobCompatibility" ||
            suite === "linkedApi" ||
            mixedProject ||
            suite === "taskRetries" ||
            suite === "taskCheckpoints" ||
            suite === "taskCancellation" ||
            suite === "taskCleanup" ||
            suite === "taskHooks" ||
            suite === "usage" ||
            suite === "reservations" ||
            suite === "suspension" ||
            suite === "taskSchedules" ||
            suite === "push" ||
            suite === "replacement" ||
            suite === "lifecycle" ||
            suite === "retirement" ||
            suite === "apps" ||
            suite === "resize"
          ? "release"
          : suite;
      // Only copy application inputs. Next and dotenv must never load a developer's .env.
      // Match apps/web's depth so the same reviewed catalog resolves in both.
      const root = await mkdtemp(resolve("../../.console-e2e-"));
      const dir = join(root, "web");
      const cleanup = new AsyncDisposableStack();
      cleanup.defer(() =>
        rm(root, { recursive: true, force: true, maxRetries: 4 }),
      );
      try {
        for (const file of [
          "src",
          "public/assets",
          "postcss.config.mjs",
          "tsconfig.json",
          "package.json",
        ]) {
          await cp(file, join(dir, file), { recursive: true });
        }
        await cp("test/console/next.fixture.mjs", join(dir, "next.config.mjs"));
        const registry =
          suite === "images" ? cleanup.use(await ociServer()) : undefined;
        if (registry) {
          await writeFile(
            join(dir, "registry.json"),
            JSON.stringify(registry.manager),
          );
          await writeFile(
            join(dir, "src/config/image-cleanup.json"),
            JSON.stringify({ enabled: true }),
          );
        }
        const artifacts =
          suite === "artifacts" || suite === "taskExecution"
            ? cleanup.use(await artifactBucket())
            : undefined;
        if (!artifacts) {
          await writeFile(
            join(dir, "src/config/artifacts.json"),
            JSON.stringify({ enabled: false, passed: [], bucket: null }),
          );
        } else {
          await writeFile(
            join(dir, "src/config/artifacts.json"),
            JSON.stringify({
              enabled: true,
              passed: ["P10"],
              bucket: artifacts.settings.bucket,
            }),
          );
        }
        const mail =
          suite === "jobCompatibility" ? await noticeMailbox() : undefined;
        if (mail) {
          cleanup.defer(() => {
            mail.close();
          });
          await writeFile(
            join(dir, "src/config/email.json"),
            JSON.stringify(mail.settings),
          );
          await writeFile(
            join(dir, "notice-mail.json"),
            JSON.stringify({ port: mail.port }),
          );
        }
        const payments =
          journey === "controlRecovery" ||
          suite === "firstCustomer" ||
          suite === "payments" ||
          journey === "renewalGrace"
            ? await razorpayFixture()
            : undefined;
        if (payments) cleanup.defer(payments.close);
        if (suite === "quotes" || payments) {
          const { quotePrices } = await import("./quote-prices");
          await writeFile(
            join(dir, "src/config/billing.json"),
            JSON.stringify(payments?.settings ?? quotePrices),
          );
        }
        // Exercise the paused console independently of the shipped approvals.
        if (integrations === "identity") {
          const path = join(dir, "src/config/releases.json");
          const settings = JSON.parse(await readFile(path, "utf8"));
          await writeFile(
            path,
            JSON.stringify({ ...settings, enabled: false, passed: [] }),
          );
        }
        if (integrations === "emptyFleet") {
          // Match the Vercel export. No recovery process or fake node is running.
          await writeFile(
            join(dir, "src/instrumentation.ts"),
            "export async function register() {}\nexport async function stopRecovery() {}\n",
          );
          await writeFile(
            join(dir, "src/config/hardware-evidence.json"),
            JSON.stringify({ profiles: [] }),
          );
        } else if (integrations === "pending") {
          await writeFile(
            join(dir, "src/config/activation.json"),
            JSON.stringify({
              workos: false,
              privateImports: false,
              publicWorkloads: false,
            }),
          );
        } else {
          // Only the temporary copy can use the loopback identity provider.
          await writeFile(
            join(dir, "src/config/activation.json"),
            JSON.stringify({
              workos: true,
              privateImports: integrations === "import",
              publicWorkloads:
                integrations === "capacity" ||
                integrations === "execution" ||
                integrations === "recovery" ||
                integrations === "release" ||
                integrations === "bindings" ||
                integrations === "domains" ||
                integrations === "kvm",
            }),
          );
        }

        if (
          integrations === "hardware" ||
          integrations === "capacity" ||
          integrations === "execution" ||
          integrations === "release" ||
          integrations === "recovery"
        ) {
          const { fixtureEvidence } = await import("../hardware-evidence");
          const review = fixtureEvidence();
          if (suite === "provisioning") {
            const frontend = review.profiles[0]!;
            for (const digit of "23456") {
              const candidate = structuredClone(frontend);
              candidate.measurements.hostId = digit.repeat(64);
              review.profiles.push(candidate);
            }
          }
          if (suite === "postgresResize") {
            const minimum = review.profiles.find(
              (p) => p.profileId === "pg-0.25",
            )!;
            for (const cu of [0.5, 1, 2, 3, 4]) {
              review.profiles.push({
                ...minimum,
                profileId: "pg-" + cu,
                cpuMillicores: cu * 1000,
                memoryBytes: cu * 4_000_000_000,
                status: cu === 3 ? "UNTESTED" : "VALIDATED",
              });
            }
          }
          if (integrations === "release") {
            const free = review.profiles[0]!;
            if (suite === "jobs" || suite === "jobReleases") {
              review.profiles.push({
                ...free,
                workload: "task-attempt",
                profileId: "small-512",
                memoryBytes: 512_000_000,
              });
            }
            if (
              suite === "replacement" ||
              suite === "suspension" ||
              suite === "linkedApi" ||
              mixedProject ||
              suite === "lifecycle" ||
              suite === "retirement"
            )
              review.profiles.push({ ...free, workload: "backend" });
            if (suite === "resize" || suite === "apps") {
              review.profiles.push({ ...free, storageBytes: 1_000_000_000 });
              review.profiles.push({ ...free, workload: "backend" });
              for (const workload of ["frontend", "backend"]) {
                review.profiles.push({
                  ...free,
                  workload,
                  profileId: "standard-1g",
                  cpuMillicores: 1000,
                  memoryBytes: 1_000_000_000,
                });
              }
              review.profiles.push({
                ...free,
                workload: "build",
                profileId: "build-starter",
                passed: [...free.passed, "P04", "P05", "P06"],
                cpuMillicores: 2000,
                memoryBytes: 4_000_000_000,
                storageBytes: 10_000_000_000,
              });
            }
            review.profiles.push({
              ...free,
              workload: "build",
              profileId: "build-free",
              passed: [...free.passed, "P04", "P05", "P06"],
              cpuMillicores: 1000,
              memoryBytes: 2000000000,
              storageBytes: 2000000000,
            });
          }
          if (
            integrations === "execution" ||
            suite === "usage" ||
            suite === "taskHooks" ||
            suite === "taskInspection"
          ) {
            const free = review.profiles.find(
              (profile) => profile.workload === "task-attempt",
            )!;
            review.profiles.push({
              ...free,
              workload: "customer-hook-attempt",
            });
          }
          if (multipleNodes) {
            for (const profile of [...review.profiles]) {
              const spare = structuredClone(profile);
              spare.measurements.hostId = "4".repeat(64);
              spare.measurements.bundleDigest = "6".repeat(64);
              review.profiles.push(spare);
            }
          }
          await writeFile(
            join(dir, "src/config/hardware-evidence.json"),
            JSON.stringify(review),
          );
        }

        // Only the explicit KVM suite uses an independently reviewed profile
        // file and private tunnel. Never substitute the loopback runtime.
        if (integrations === "kvm") {
          await cp(
            "/etc/nmt/check-hardware.json",
            join(dir, "src/config/hardware-evidence.json"),
          );
        }

        let records;
        if (integrations === "domains") {
          const dns = cleanup.use(await domainRecords());
          records = dns.records;
          const path = join(dir, "src/config/domains.json");
          await writeFile(
            path,
            JSON.stringify({
              ...JSON.parse(await readFile(path, "utf8")),
              verification: true,
              routing: true,
              nameservers: [dns.address],
            }),
          );
        }
        const db = new ConsoleDatabase(join(dir, "data"));
        await db.waitReady;
        cleanup.defer(() => db.close());
        await seed(db);
        const postgres = new PGLiteSocketServer({
          db,
          host: "127.0.0.1",
          port: 0,
          maxConnections: 32,
        });
        await postgres.start();
        cleanup.defer(() => postgres.stop());
        const management =
          journey === "controlRecovery" || journey === "writerRecovery"
            ? cleanup.use(await recoveryFixture(dir))
            : undefined;
        const databaseURL =
          management?.url ??
          `postgres://postgres@${postgres.getServerConn()}/postgres`;
        let custodyURL: string | undefined;
        let custody: PGlite | undefined;
        if (
          integrations === "secrets" ||
          integrations === "emptyFleet" ||
          integrations === "release" ||
          postgresSuite
        ) {
          // Restore can verify the current credentials concurrently with a
          // gateway handshake, a browser refresh or a scheduled backup.
          custody = new ConsoleDatabase(join(root, "custody"));
          await custody.waitReady;
          cleanup.defer(() => custody!.close());
          await custody.exec(
            await readFile(
              "../../packages/database/database/secret-custody.sql",
              "utf8",
            ),
          );
          const server = new PGLiteSocketServer({
            db: custody,
            host: "127.0.0.1",
            port: 0,
            maxConnections: 32,
          });
          await server.start();
          cleanup.defer(() => server.stop());
          custodyURL = `postgres://postgres@${server.getServerConn()}/postgres`;
        }

        const host = await providers();
        cleanup.defer(host.runtime.close);
        host.server.listen(0, "127.0.0.1");
        await once(host.server, "listening");
        cleanup.defer(async () => {
          host.server.closeAllConnections();
          host.server.close();
          await once(host.server, "close");
        });
        const address = host.server.address();
        if (!address || typeof address === "string")
          throw new Error("No provider port");
        let connections: string | undefined;
        const existingHosts: ConsoleFixture["existingHosts"] = [];
        if (bootstrap) {
          for (const digit of "12") {
            const candidate = await existingHostFixture(digit.repeat(64));
            cleanup.defer(candidate.close);
            existingHosts.push(candidate);
          }
          connections = JSON.stringify(existingHosts.map((item) => item.route));
        }
        const maas =
          journey === "maas" ? await maasFixture(existingHosts[0]!) : undefined;
        if (maas) {
          cleanup.defer(maas.close);
          await writeFile(
            join(dir, "src/config/maas.json"),
            JSON.stringify(maas.review),
          );
        }
        if (multipleNodes) {
          host.spareListener.listen(0, "127.0.0.1");
          await once(host.spareListener, "listening");
          cleanup.defer(async () => {
            host.spareListener.closeAllConnections();
            host.spareListener.close();
            await once(host.spareListener, "close");
          });
          const peer = host.spareListener.address();
          if (!peer || typeof peer === "string")
            throw new Error("Missing spare listener");
          connections = JSON.stringify([
            {
              baseUrl: "http://127.0.0.1:" + address.port,
              signingKey,
              publicKey: host.workload.publicKey,
            },
            {
              baseUrl: "http://127.0.0.1:" + peer.port,
              signingKey: host.spareSigningKey,
              publicKey: host.spare.publicKey,
            },
          ]);
        }
        if (integrations === "release") {
          host.releases.registry = !!registry;
          host.releases.url = "http://127.0.0.1:" + address.port + "/result";
        }

        // Use the regular SDK against the local provider in this copy only.
        const settingsPath = join(dir, "src/config/session.json");
        const sessionSettings = JSON.parse(
          await readFile(settingsPath, "utf8"),
        );
        await writeFile(
          settingsPath,
          JSON.stringify({
            ...sessionSettings,
            workosConnection: {
              apiHostname: "127.0.0.1",
              port: address.port,
              https: false,
            },
          }),
        );

        const encryptionKey = randomBytes(32).toString("hex");
        const redis =
          suite === "taskExecution" ||
          suite === "taskInspection" ||
          suite === "jobCompatibility" ||
          suite === "linkedApi" ||
          mixedProject ||
          suite === "taskRetries" ||
          suite === "taskCheckpoints" ||
          suite === "taskCancellation" ||
          suite === "taskCleanup" ||
          suite === "taskHooks" ||
          suite === "usage" ||
          suite === "taskSchedules"
            ? cleanup.use(await taskRedis())
            : undefined;
        if (redis) await redis.queue.pause();
        if (integrations !== "emptyFleet") {
          const path = join(dir, "src/config/releases.json");
          const settings = JSON.parse(await readFile(path, "utf8"));
          await writeFile(
            path,
            JSON.stringify({ ...settings, taskExecution: !!redis }),
          );
        }
        const serviceKey = randomBytes(32).toString("hex");
        let disconnectBroker: (() => Promise<void>) | undefined;
        let reconnect: (() => Promise<void>) | undefined;
        if (integrations === "release" || postgresSuite) {
          const connect = postgresSuite
            ? (directory: string, config: Record<string, string>) =>
                host.setupPostgres(
                  directory,
                  config,
                  suite === "postgresBackup" ||
                    suite === "postgresRetention" ||
                    suite === "postgresDeletion" ||
                    suite === "postgresHistory" ||
                    suite === "postgresRestore" ||
                    suite === "postgresRestoreFailure" ||
                    suite === "postgresRestoreTime" ||
                    upgrade,
                  suite === "postgresHistory" || suite === "postgresRestoreTime"
                    ? 5
                    : 600,
                  upgrade,
                )
            : host.releases.connect.bind(host.releases);
          const brokerSettings = (postgres: boolean) => ({
            ...(postgres && {
              NODE_SIGNING_KEY: signingKey,
              API_BASE_URL: `http://127.0.0.1:${address.port}`,
            }),
            DEV_DATABASE_URL: management?.url ?? databaseURL,
            PROD_DATABASE_URL: management?.url ?? databaseURL,
            ...(management && {
              CONTROL_AUTHORITY_DATABASE_URL: management.authority,
            }),
            BASE_DOMAIN: "example.invalid",
            ENV_ENCRYPTION_KEY: encryptionKey,
            SERVICE_SECRET_KEY: serviceKey,
            SECRET_AUTHORITY_DATABASE_URL: custodyURL!,
          });
          // The mixed project uses both private peers against the same
          // console and custody databases. Neither can stand in for the other.
          if (mixedProject) {
            cleanup.defer(
              await host.setupPostgres(
                dir,
                brokerSettings(true),
                false,
                600,
                false,
              ),
            );
          }
          const connectBroker = () =>
            connect(dir, brokerSettings(postgresSuite));
          let disconnect = await connectBroker();
          cleanup.defer(() => disconnect());
          disconnectBroker = async () => {
            await disconnect();
            disconnect = async () => {};
          };
          reconnect = async () => {
            disconnect = await connectBroker();
          };
        }
        const webhookSecret = randomBytes(32).toString("hex");
        const serverOptions: import("node:child_process").ForkOptions = {
          cwd: dir,
          execArgv: [],
          // Next development request logs include the OAuth callback query string.
          stdio: maas
            ? ["ignore", "pipe", "pipe", "ipc"]
            : ["ignore", "ignore", "inherit", "ipc"],
          env: {
            NODE_ENV: "development",
            ...(management && {
              CONTROL_AUTHORITY_DATABASE_URL: management.authority,
            }),
            ...payments?.env,
            ...(registry && { REGISTRY_CLEANUP_TOKEN: registry.cleanup }),
            ...mail?.env,
            ...(artifacts && {
              ARTIFACT_ENDPOINT: artifacts.settings.endpoint,
              ARTIFACT_ACCESS_KEY: artifacts.settings.accessKeyId,
              ARTIFACT_SECRET: artifacts.settings.secretAccessKey,
            }),
            ...(redis && {
              REDIS_HOST: redis.connection.host,
              REDIS_PORT: String(redis.connection.port),
              REDIS_PASSWORD: redis.connection.password,
            }),
            TEMP: dir,
            HOME: dir,
            USERPROFILE: dir,
            LOCALAPPDATA: dir,
            APPDATA: dir,
            DEV_DATABASE_URL: databaseURL,
            PROD_DATABASE_URL: databaseURL,
            BASE_DOMAIN: "example.invalid",
            ...(integrations === "release" && {
              RELEASE_BROKER_URL: `http://127.0.0.1:${address.port}`,
              RELEASE_BROKER_SIGNING_KEY: host.releases.signingKey,
            }),
            WORKLOAD_NODE_CONNECTIONS: connections,
            MAAS_API_KEY: maas?.credential,
            ...(bootstrap && { PROVISIONER_DATABASE_URL: databaseURL }),
            NODE_SIGNING_KEY:
              integrations === "kvm"
                ? process.env.NODE_SIGNING_KEY
                : signingKey,
            API_BASE_URL:
              integrations === "kvm"
                ? process.env.API_BASE_URL
                : `http://127.0.0.1:${address.port}`,
            WORKOS_CLIENT_ID: "client_console",
            WORKOS_API_KEY: "sk_fixture",
            WORKOS_COOKIE_PASSWORD: randomBytes(32).toString("hex"),
            GITHUB_APP_ID: "1",
            GITHUB_APP_WEBHOOK_SECRET: webhookSecret,
            GITHUB_APP_SLUG: "console",
            GITHUB_APP_CLIENT_ID: "Iv1.console",
            GITHUB_APP_CLIENT_SECRET: "fixture-oauth-secret",
            GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", {
              modulusLength: 2048,
              privateKeyEncoding: { type: "pkcs8", format: "pem" },
              publicKeyEncoding: { type: "spki", format: "pem" },
            }).privateKey,
            ENV_ENCRYPTION_KEY: encryptionKey,
            SERVICE_SECRET_KEY: serviceKey,
            SECRET_AUTHORITY_DATABASE_URL: custodyURL,
          },
        };
        const launch = () => {
          const server = fork(
            new URL("./next-server.mjs", import.meta.url),
            [],
            serverOptions,
          );
          maas?.checkLogs(server.stdout);
          maas?.checkLogs(server.stderr);
          return server;
        };
        await management?.enroll(serverOptions.env!, host.workload.publicKey);
        let child = launch();
        const stop = async () => {
          if (!child.connected) return;
          const exited = once(child, "exit");
          const deadline = setTimeout(() => child.kill(), 5000);
          child.disconnect();
          await exited;
          clearTimeout(deadline);
        };
        cleanup.defer(stop);
        const ready = async (): Promise<string> => {
          const [url] = await Promise.race([
            once(child, "message"),
            once(child, "exit").then(() => {
              throw new Error("Console server exited");
            }),
          ]);
          return url;
        };
        const origin = await ready();
        const activation = JSON.parse(
          await readFile(join(dir, "src/config/activation.json"), "utf8"),
        );
        await use({
          management:
            management &&
            Object.assign(management, {
              async restore(whileOffline: () => void) {
                await stop();
                if (host.postgres) await host.postgres.disconnectManagement();
                else await disconnectBroker?.();
                await management.recover(serverOptions.env!, whileOffline);
                if (host.postgres)
                  host.postgres.reconnectManagement(management.url);
                else await reconnect?.();
                child = launch();
                return ready();
              },
            }),
          existingHosts,
          maas,
          artifacts,
          registry,
          tasks: redis?.queue,
          async disconnectRun(runId) {
            const reply = once(child, "message");
            child.send({ disconnectRun: runId });
            const [connected] = await reply;
            if (!connected) throw new Error("Run stream was not connected");
          },
          async crashTaskReplica(runId) {
            if (!redis || !(await redis.queue.isPaused()))
              throw new Error("Expected a paused fixture queue");
            await expect
              .poll(async () => !!(await redis.queue.getJob(runId)))
              .toBe(true);
            const job = await redis.queue.getJob(runId);
            if (!job || typeof job.data !== "string") {
              throw new Error("Task notification unavailable");
            }
            // Deliver the same notification to a second process first.
            // Keep the original in BullMQ for the surviving console worker.
            const replica = fork(
              new URL("./task-replica.fixture.ts", import.meta.url),
              [],
              {
                cwd: dir,
                execArgv: [
                  "--import",
                  pathToFileURL(resolve("tests/server-only.mjs")).href,
                  "--import",
                  "tsx",
                ],
                env: {
                  NODE_ENV: "test",
                  TEMP: dir,
                  HOME: dir,
                  DEV_DATABASE_URL: databaseURL,
                  PROD_DATABASE_URL: databaseURL,
                  BASE_DOMAIN: "example.invalid",
                  API_BASE_URL: `http://127.0.0.1:${address.port}`,
                  NODE_SIGNING_KEY: signingKey,
                },
              },
            );
            const exited = once(replica, "exit");
            const deadline = setTimeout(() => replica.kill(), 45_000);
            let assigned!: () => void;
            const assignment = new Promise<void>((resolve) => {
              assigned = resolve;
            });
            host.releases.beforeTaskReply = async () => {
              assigned();
              await exited;
            };
            const events = new QueueEvents(redis.queue.name, {
              connection: redis.connection,
            });
            try {
              await events.waitUntilReady();
              replica.send(job.data);
              await Promise.race([
                assignment,
                exited.then(() => {
                  throw new Error("Replica exited before assignment");
                }),
              ]);
              // Consume the original while the other worker is awaiting
              // the guest. Removal alone could also mean delivery failed.
              await Promise.all([
                job.waitUntilFinished(events, 10_000),
                redis.queue.resume(),
              ]);
              await redis.queue.pause();
              if (!replica.kill("SIGKILL")) {
                throw new Error(
                  "Replica exited before the duplicate completed",
                );
              }
              await exited;
              return { name: job.name, data: job.data };
            } finally {
              clearTimeout(deadline);
              host.releases.beforeTaskReply = undefined;
              if (replica.connected) replica.kill();
              await events.close();
            }
          },
          async restart(options) {
            if (options?.crashWithAdmissionClosed) {
              const exited = once(child, "exit");
              child.kill("SIGKILL");
              await exited;
              await writeFile(
                join(dir, "src/config/activation.json"),
                JSON.stringify({ ...activation, publicWorkloads: false }),
              );
            } else {
              await stop();
            }
            child = launch();
            return ready();
          },
          webhookSecret,
          async delayCommit(commit) {
            const ready = once(child, "message");
            child.send({ commit, hold: true });
            await ready;
            return {
              checking: once(child, "message"),
              async resume() {
                const resumed = once(child, "message");
                child.send({ resume: commit });
                await resumed;
              },
            };
          },
          async setBranchHead(commit) {
            const ready = once(child, "message");
            child.send({ commit });
            await ready;
          },
          origin,
          db,
          payments,
          mail,
          host,
          custody,
          databaseURL,
          activation,
          records,
        });
      } finally {
        await cleanup.disposeAsync();
      }
    },
    { scope: "worker", timeout: 120_000 },
  ],
});

export async function ownerConnection(page: Page, origin: string) {
  const cookies = await page.context().cookies(origin);
  const session = cookies.find(
    (cookie) => cookie.name === "__Host-nmt-session",
  );
  if (!session) throw new Error("Expected a signed-in fixture owner");
  return { origin, session: session.value };
}

export async function openConsole(page: Page, origin: string) {
  await page.goto(origin);
  await page.getByRole("link", { name: "Log in" }).first().click();
  await page
    .getByRole("link", { name: "Open console" })
    .click({ timeout: 15_000 });
}

// Advance only the disposable delivery clock. A fresh notification must
// be consumed without issuing a guest, even after the server restarts.
export async function deliverWhileHeld(app: ConsoleFixture, runId: string) {
  const { tasks, db, host } = app;
  if (!tasks) throw new Error("Task queue unavailable");
  const assigned = host.releases.assigned.size;
  await tasks.drain();
  await db.query('UPDATE "TaskRunOutbox" SET "dueAt"=now() WHERE "runId"=$1', [
    runId,
  ]);
  await expect.poll(async () => !!(await tasks.getJob(runId))).toBe(true);
  await tasks.resume();
  await expect.poll(async () => !!(await tasks.getJob(runId))).toBe(false);
  await tasks.pause();
  expect(host.releases.assigned.size).toBe(assigned);
  expect(host.workload.vms.size).toBe(0);
}

export async function flagExternalChange(page: Page, version: number) {
  const dialog = page.getByRole("dialog");
  const history = dialog.getByText("Release history", { exact: true });
  await history.click();
  const releases = dialog.getByRole("list", { name: "Job releases" });
  const summary = releases.getByText(new RegExp(`^Version ${version} ·`));
  await summary.click();
  const selected = releases.getByRole("listitem").filter({
    has: page.getByText(new RegExp(`^Version ${version} ·`)),
  });
  await selected
    .getByRole("button", { name: "Flag external API change" })
    .click();
  await expect(summary).toContainText("On hold");
  await summary.click();
  await history.click();
}

export async function resumeVersion(page: Page, version: number) {
  const dialog = page.getByRole("dialog");
  const history = dialog.getByText("Release history", { exact: true });
  await history.click();
  const releases = dialog.getByRole("list", { name: "Job releases" });
  const summary = releases.getByText(new RegExp(`^Version ${version} ·`));
  await expect(summary).toContainText("On hold");
  await summary.click();
  await releases
    .getByLabel(`I reviewed version ${version} for production`)
    .check();
  await releases
    .getByRole("button", { name: `Resume version ${version}`, exact: true })
    .click();
  await expect(summary).not.toContainText("On hold");
  await summary.click();
  await history.click();
}

export async function signIn(page: Page, origin: string) {
  await openConsole(page, origin);
  await page.getByRole("link", { name: /catalog/ }).click({ timeout: 30_000 });
}

export async function verifyAdmin(page: Page, origin: string) {
  const response = await page.request.post(`${origin}/api/auth/step-up`, {
    headers: { Origin: origin },
    data: { code: "235711" },
  });
  if (response.status() !== 204)
    throw new Error("Administrator verification failed");
}
