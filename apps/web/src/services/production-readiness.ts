import "server-only";
import { productionSites } from "../config/production-sites";
import activation from "../config/activation.json";
import artifacts from "../config/artifacts.json";
import { plansOnly } from "../config/billing-policy";
import domains from "../config/domains.json";
import backups from "../config/postgres-backups.json";
import postgres from "../config/postgresql.json";
import privateHost from "../config/private-host.json";
import settings from "../config/releases.json";
import { approvedPostgres, postgresBackupsEnabled } from "./postgres-admission";
import {
  missingReleaseChecks,
  releaseChecks,
  releaseKeysValid,
} from "./release-policy";
import { digest, receiptScope, signingSecret } from "./resend";

export function separateDatabases(primary: string, custody: string) {
  function database(value: string) {
    if (!URL.canParse(value)) return;
    const url = new URL(value);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname ||
      !/^\/[a-zA-Z0-9_.-]+$/.test(url.pathname) ||
      ["host", "port", "database", "dbname", "options"].some((key) =>
        url.searchParams.has(key),
      ) ||
      /nmt_web_preview/i.test(url.pathname)
    )
      return;
    // Multiple database names and pooled aliases can share one primary.
    const host = url.hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/-pooler(?=\.(?:[^.]+\.)*neon\.tech$)/, "");
    return host + ":" + (url.port || "5432");
  }
  const control = database(primary);
  const authority = database(custody);
  return !!control && !!authority && control !== authority;
}

function configurationBlockers() {
  const blockers: string[] = [];
  if (activation.workos !== true) blockers.push("Hosted sign-in is closed.");
  if (
    activation.privateImports !== false ||
    privateHost.mode !== "disabled" ||
    privateHost.origin ||
    privateHost.hostKey ||
    privateHost.operatorKey ||
    privateHost.operatorEmailHash
  ) {
    blockers.push(
      "Remove private imports and preview pairing from the release.",
    );
  }
  if (!releaseKeysValid) {
    blockers.push(
      "Use distinct signing keys for the source broker and image publisher.",
    );
  }
  if (
    !artifacts.enabled ||
    !artifacts.bucket ||
    !(artifacts.passed as string[]).includes("P10") ||
    backups.bucket === artifacts.bucket
  )
    blockers.push("Verify separate artifact storage.");
  if (!receiptScope()) {
    blockers.push("Verify notification delivery.");
  }
  if (!plansOnly) {
    blockers.push("Keep checkout and payment collection off for this release.");
  }
  if (settings.productionTarget === "console") {
    // A web rollout can accept work without installing a worker. Requests
    // still need a physical reservation before the coordinator can start them.
    if (
      typeof activation.publicWorkloads !== "boolean" ||
      settings.enabled !== activation.publicWorkloads ||
      settings.taskExecution !== activation.publicWorkloads
    ) {
      blockers.push("Set workload, release and task admission together.");
    }
    if (
      postgres.enabled !== false ||
      backups.enabled !== false ||
      domains.verification !== false ||
      domains.routing !== false ||
      domains.publicIngress.length !== 0
    ) {
      blockers.push(
        "Use a platform release to activate database hosting or public routing.",
      );
    }
    if (receiptScope()?.enabled !== false) {
      blockers.push("Pause outgoing mail for a console release.");
    }
  } else if (settings.productionTarget !== "platform") {
    blockers.push("Select a production release target.");
  }
  return blockers;
}

function workloadBlockers() {
  const blockers: string[] = [];
  if (activation.publicWorkloads !== true)
    blockers.push("Customer workloads are closed.");
  if (domains.verification !== true)
    blockers.push("Verify customer DNS ownership.");
  if (!domains.publicIngress.length)
    blockers.push("Verify the customer HTTPS endpoint.");
  if (domains.routing !== true)
    blockers.push("Verify customer traffic routing.");
  if (settings.enabled !== true) blockers.push("Source releases are disabled.");
  if (settings.taskExecution !== true)
    blockers.push("Job execution is disabled.");
  if (!approvedPostgres(postgres))
    blockers.push("Verify the PostgreSQL workload image and limits.");
  if (!postgresBackupsEnabled || !backups.bucket)
    blockers.push("Verify PostgreSQL backup recovery.");
  return blockers;
}

// A closed launch can pause automatic deployment. It must never hide a
// broken console configuration or weaken the strict CLI and runtime checks.
export function productionSettingsReport() {
  const configuration = configurationBlockers();
  const workloads = workloadBlockers();
  const admission =
    settings.productionTarget === "console" && activation.publicWorkloads
      ? configuration
      : workloads;
  for (const id of missingReleaseChecks) {
    admission.push(id + " · " + releaseChecks[id] + ".");
  }
  return {
    target: settings.productionTarget,
    publicWorkloads: activation.publicWorkloads,
    sourceReleases: settings.enabled,
    taskExecution: settings.taskExecution,
    outgoingMail: receiptScope()?.enabled,
    configuration,
    workloads,
  };
}

export function productionSettingsBlockers() {
  const report = productionSettingsReport();
  return [...report.configuration, ...report.workloads];
}

// A console release has no worker or host installer. The normal release,
// worker and CLI still require all independent workload evidence.
export function productionConsoleSettingsBlockers() {
  const blockers = productionSettingsReport().configuration;
  if (settings.productionTarget !== "console") {
    blockers.push("This revision is not configured for a console release.");
  }
  return blockers;
}

function runtimeConnectionBlockers(env: NodeJS.ProcessEnv) {
  const blockers: string[] = [];
  // Both the console and the task worker store artifacts. Neither should
  // have the independent database archive or recovery credentials.
  if (
    !/^https:\/\/[a-f0-9]{32}(\.(eu|fedramp))?\.r2\.cloudflarestorage\.com$/.test(
      env.ARTIFACT_ENDPOINT ?? "",
    ) ||
    !env.ARTIFACT_ACCESS_KEY ||
    !env.ARTIFACT_SECRET
  ) {
    blockers.push("Configure the private artifact connection.");
  }
  if (
    env.POSTGRES_BACKUP_ACCESS_KEY ||
    env.POSTGRES_BACKUP_SECRET ||
    env.POSTGRES_RECOVERY_KEYS
  ) {
    blockers.push("Keep database backup credentials on the backup broker.");
  }
  if (
    !productionSites(
      env.NEXT_PUBLIC_WORKOS_REDIRECT_URI ?? "",
      env.BASE_DOMAIN ?? "",
    )
  ) {
    blockers.push(
      "Use the registered deploy.nmtsolutions.in callback and numbered app zone.",
    );
  }
  if (
    env.DB_ENV !== "production" ||
    !separateDatabases(
      env.PROD_DATABASE_URL ?? "",
      env.SECRET_AUTHORITY_DATABASE_URL ?? "",
    )
  ) {
    blockers.push(
      "Select the production control database and separate secret authority.",
    );
  }
  if (
    !separateDatabases(
      env.PROD_DATABASE_URL ?? "",
      env.CONTROL_AUTHORITY_DATABASE_URL ?? "",
    ) ||
    !separateDatabases(
      env.SECRET_AUTHORITY_DATABASE_URL ?? "",
      env.CONTROL_AUTHORITY_DATABASE_URL ?? "",
    )
  ) {
    blockers.push("Configure the independent control authority cluster.");
  }
  return blockers;
}

export function productionRuntimeBlockers(env: NodeJS.ProcessEnv) {
  return [...productionSettingsBlockers(), ...runtimeConnectionBlockers(env)];
}

// Stage the sender before the first cutover. Only the app's email setting
// starts delivery, after signed receipts have passed the live test.
export function productionWorkerConnectionBlockers(env: NodeJS.ProcessEnv) {
  const blockers = runtimeConnectionBlockers(env);
  const scope = receiptScope();
  if (
    !scope ||
    !env.RESEND_API_KEY ||
    digest(env.RESEND_API_KEY) !== scope.keyFingerprint ||
    !signingSecret(env) ||
    !env.WORKOS_API_KEY ||
    !env.WORKOS_CLIENT_ID
  ) {
    blockers.push("Configure the notification worker and verified sender.");
  }
  if (env.GITHUB_APP_PRIVATE_KEY || env.WORKOS_COOKIE_PASSWORD) {
    blockers.push("Keep console credentials off the recovery worker.");
  }

  return blockers;
}

export function productionWorkerBlockers(env: NodeJS.ProcessEnv) {
  return [
    ...productionSettingsBlockers(),
    ...productionWorkerConnectionBlockers(env),
  ];
}

// Only the web process exchanges OAuth codes and authenticates push deliveries.
export function productionBlockers(
  env: NodeJS.ProcessEnv,
  target: "platform" | "console" = "platform",
) {
  const blockers =
    target === "console"
      ? [
          ...productionConsoleSettingsBlockers(),
          ...runtimeConnectionBlockers(env),
        ]
      : productionRuntimeBlockers(env);

  if (receiptScope() && !signingSecret(env)) {
    blockers.push("Configure the notification signing secret.");
  }
  if (env.RESEND_API_KEY) {
    blockers.push("Keep the sending key on the notification worker.");
  }

  if (
    !env.WORKOS_API_KEY ||
    !env.WORKOS_CLIENT_ID ||
    (env.WORKOS_COOKIE_PASSWORD?.length ?? 0) < 32
  ) {
    blockers.push("Configure WorkOS sign-in and the session password.");
  }

  if (
    !env.GITHUB_APP_CLIENT_ID ||
    !env.GITHUB_APP_CLIENT_SECRET ||
    !env.GITHUB_APP_WEBHOOK_SECRET
  ) {
    blockers.push(
      "Complete GitHub App authorization and signed push delivery.",
    );
  }
  return blockers;
}
