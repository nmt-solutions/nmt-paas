import "server-only";
import { productionSites } from "../config/production-sites";
import activation from "../config/activation.json";
import artifacts from "../config/artifacts.json";
import billing from "../config/billing.json";
import domains from "../config/domains.json";
import email from "../config/email.json";
import evidence from "../config/hardware-evidence.json";
import backups from "../config/postgres-backups.json";
import postgres from "../config/postgresql.json";
import privateHost from "../config/private-host.json";
import settings from "../config/releases.json";
import {
  hardwareChoices,
  platformHardware,
  reviewedProfiles,
} from "./hardware-profiles";
import { planNames, planTerms } from "./plan-terms";
import { approvedPostgres, postgresBackupsEnabled } from "./postgres-admission";
import { missingReleaseChecks, releasesEnabled } from "./release-policy";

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

// Read the same catalog and measured profiles used for placement. Invalid,
// boot-only and synthetic unmeasured reports cannot create public capacity.
function hardwareGaps() {
  const profiles = reviewedProfiles(evidence).filter(
    (profile) => profile.measurements,
  );
  const measured = { ...evidence, profiles };
  const gaps: string[] = [];
  for (const name of planNames) {
    const terms = planTerms(name);
    const missing: string[] = [];
    if (!platformHardware(terms, "frontend", "build", measured))
      missing.push("build");
    for (const kind of ["frontend", "backend", "database", "job"] as const) {
      if (!hardwareChoices(terms, kind, measured).length) missing.push(kind);
    }
    if (!hardwareChoices(terms, "job", measured, true).length)
      missing.push("hooks");
    if (!platformHardware(terms, "database", "maintenance", measured))
      missing.push("maintenance");
    if (missing.length)
      gaps.push(name + " needs measured hardware for " + missing.join(", "));
  }
  return gaps;
}

export function productionSettingsBlockers() {
  const blockers: string[] = [];
  if (activation.workos !== true) blockers.push("Hosted sign-in is closed.");
  if (activation.publicWorkloads !== true)
    blockers.push("Customer workloads are closed.");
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
  if (
    !domains.verification ||
    !domains.routing ||
    !domains.publicIngress.length
  ) {
    blockers.push("Verify customer DNS, HTTPS and routing.");
  }
  if (!releasesEnabled || !settings.taskExecution) {
    blockers.push("Review source, publication and job execution settings.");
  }
  if (missingReleaseChecks.length)
    blockers.push("Missing release checks " + missingReleaseChecks.join(", "));
  blockers.push(...hardwareGaps());
  if (
    !approvedPostgres(postgres) ||
    !postgresBackupsEnabled ||
    !backups.bucket
  ) {
    blockers.push("Verify PostgreSQL and its backup and recovery storage.");
  }
  if (
    !artifacts.enabled ||
    !artifacts.bucket ||
    !(artifacts.passed as string[]).includes("P10") ||
    backups.bucket === artifacts.bucket
  )
    blockers.push("Verify separate artifact storage.");
  if (!email.enabled || !email.signedWebhooks)
    blockers.push("Verify notification delivery.");
  if (!billing.merchantApproved || !billing.rateCard || !billing.checkout) {
    blockers.push("Review merchant approval and billing settings.");
  }
  return blockers;
}

export function productionRuntimeBlockers(env: NodeJS.ProcessEnv) {
  const blockers = productionSettingsBlockers();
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

// Only the web process exchanges OAuth codes and authenticates push deliveries.
export function productionBlockers(env: NodeJS.ProcessEnv) {
  const blockers = productionRuntimeBlockers(env);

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
