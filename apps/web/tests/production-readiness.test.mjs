import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  productionBlockers,
  productionRuntimeBlockers,
  productionSettingsReport,
  productionWorkerBlockers,
  separateDatabases,
} from "../src/services/production-readiness.ts";
import { productionSites } from "../src/config/production-sites.ts";
import {
  isPlanComparisonOnly,
  plansOnly,
} from "../src/config/billing-policy.ts";
import { customDomain } from "../src/services/domain-policy.ts";
import { emailScope, receiptScope } from "../src/services/resend.ts";
import email from "../src/config/email.json";
import activation from "../src/config/activation.json";
import hardware from "../src/config/hardware-evidence.json";

test("a sending key cannot activate mail or replace signed receipts", () => {
  const previous = { ...email };
  const sender = "fixture-only";
  const env = {
    RESEND_API_KEY: sender,
    RESEND_WEBHOOK_SECRET: "whsec_" + "a".repeat(32),
    WORKOS_API_KEY: "test-only",
    WORKOS_CLIENT_ID: "client_fixture",
  };
  const worker = "Configure the notification worker and verified sender.";
  const pending = "Verify notification delivery.";
  const secret = "Configure the notification signing secret.";
  try {
    Object.assign(email, {
      enabled: true,
      p17Passed: true,
      signedWebhooks: false,
      sender: "notices@notify.example.org",
      verifiedDomain: "notify.example.org",
      keyDomain: "notify.example.org",
      permission: "sending_access",
      keyFingerprint: createHash("sha256").update(sender).digest("hex"),
    });
    assert.ok(productionWorkerBlockers(env).includes(pending));
    assert.equal(receiptScope(), undefined);
    email.signedWebhooks = true;
    email.enabled = false;
    assert.equal(receiptScope()?.sender, email.sender);
    assert.equal(emailScope(), undefined);
    assert.equal(productionSettingsReport().outgoingMail, false);
    assert.ok(productionBlockers({}).includes(secret));
    const staged = productionWorkerBlockers(env);
    assert.doesNotMatch(
      staged.join("\n"),
      /outgoing mail|notification|sender/i,
    );
    assert.ok(
      productionWorkerBlockers({ ...env, RESEND_API_KEY: "wrong" }).includes(
        worker,
      ),
    );
    assert.ok(
      productionWorkerBlockers({ ...env, WORKOS_API_KEY: "" }).includes(worker),
    );
    assert.ok(
      !productionBlockers({
        RESEND_WEBHOOK_SECRET: env.RESEND_WEBHOOK_SECRET,
      }).includes(secret),
    );
    assert.ok(
      productionWorkerBlockers({
        ...env,
        GITHUB_APP_PRIVATE_KEY: "fixture",
      }).some((reason) => reason.includes("console credentials")),
    );
    email.enabled = true;
    assert.equal(productionSettingsReport().outgoingMail, true);
    assert.ok(!productionWorkerBlockers(env).includes(pending));
    assert.ok(!productionWorkerBlockers(env).includes(worker));
    for (const key of Object.keys(env)) {
      const value = key.startsWith("WORKOS") ? "" : "wrong";
      const failures = productionWorkerBlockers({ ...env, [key]: value });
      assert.ok(failures.includes(worker), key);
    }
    assert.ok(productionBlockers({}).includes(secret));
    assert.ok(!productionBlockers(env).includes(secret));
    assert.ok(
      productionBlockers(env).includes(
        "Keep the sending key on the notification worker.",
      ),
    );
    email.keyDomain = "other.example.org";
    assert.ok(productionWorkerBlockers(env).includes(pending));
  } finally {
    Object.assign(email, previous);
  }
});

test("plan comparison requires no merchant credentials and rejects partial payment setup", () => {
  const closed = { merchantApproved: false, checkout: null, rateCard: null };
  assert.equal(plansOnly, true);
  assert.equal(isPlanComparisonOnly(closed), true);
  for (const change of [
    { merchantApproved: true },
    { rateCard: {} },
    { checkout: {} },
    { checkout: undefined },
  ]) {
    assert.equal(isPlanComparisonOnly({ ...closed, ...change }), false);
  }
  assert.doesNotMatch(
    productionBlockers({}).join("\n"),
    /billing|checkout|merchant|payment/i,
  );
});

test("only the exact management callback can use the numbered NMT namespace", () => {
  const callback = "https://deploy.nmtsolutions.in/api/auth/callback";
  const zone = "nmtsolutions.in";
  assert.equal(productionSites(callback, zone), true);
  assert.equal(productionSites(callback, "in"), false);
  assert.equal(
    productionSites(callback.replace("deploy", "app1"), zone),
    false,
  );
  assert.equal(productionSites(callback.replace("https", "http"), zone), false);
  assert.equal(productionSites(callback + "?next=other", zone), false);
});

test("only numbered NMT app names can enter the domain verification flow", () => {
  const policy = {
    consoleHost: "deploy.nmtsolutions.in",
    hostedZone: "nmtsolutions.in",
    reservedZones: ["nmtsolutions.in"],
  };
  for (const label of ["app1", "app2", "app100"]) {
    const name = label + ".nmtsolutions.in";
    assert.equal(customDomain(name, policy), name);
    assert.equal(
      customDomain(name, { ...policy, consoleHost: "preview.example.com" }),
      undefined,
    );
  }
  for (const label of [
    "deploy",
    "www",
    "leadrelay",
    "app",
    "app0",
    "app01",
    "app1.other",
    "other.app2",
    "app1-redirect",
  ]) {
    assert.equal(
      customDomain(label + ".nmtsolutions.in", policy),
      undefined,
      label,
    );
  }
  assert.equal(customDomain("nmtsolutions.in", policy), undefined);
  assert.equal(customDomain("shop.example.org", policy), "shop.example.org");
});

test("alternate credentials, pooled hosts and schema overrides cannot establish database separation", () => {
  const control = "postgres://console@primary.region.neon.tech/app";
  assert.equal(
    separateDatabases(control, "postgres://vault@secondary.store/keys"),
    true,
  );
  for (const value of [
    "",
    "postgresql://different@primary.region.neon.tech:5432/app?sslmode=require",
    "postgres://vault@primary-pooler.region.neon.tech/app",
    "postgres://vault@primary-pooler.region.neon.tech/keys",
    "postgres://vault@primary.region.neon.tech/recovery",
    "postgres://vault@primary.region.neon.tech/%61pp",
    "postgres://vault@secondary.store/keys?options=-csearch_path%3Dnmt_web_preview",
    "postgres://vault@secondary.store/keys?host=primary.region.neon.tech",
  ]) {
    assert.equal(separateDatabases(control, value), false);
  }
});

test("the two authorities also need distinct endpoints", () => {
  const env = {
    DB_ENV: "production",
    PROD_DATABASE_URL:
      "postgres://console@ep-console.region.neon.tech/platform",
    CONTROL_AUTHORITY_DATABASE_URL:
      "postgres://recovery@ep-control.region.neon.tech/recovery",
    SECRET_AUTHORITY_DATABASE_URL:
      "postgres://vault@ep-control-pooler.region.neon.tech/keys",
  };
  const reason = "Configure the independent control authority cluster.";
  assert.ok(productionBlockers(env).includes(reason));
  env.SECRET_AUTHORITY_DATABASE_URL =
    "postgres://vault@ep-secrets.region.neon.tech/keys";
  assert.ok(!productionBlockers(env).includes(reason));
});

test("the console and task worker can use artifacts without access to database backups", () => {
  const connection = {
    ARTIFACT_ENDPOINT:
      "https://" + "a".repeat(32) + ".r2.cloudflarestorage.com",
    ARTIFACT_ACCESS_KEY: "artifact-test-key",
    ARTIFACT_SECRET: "artifact-test-secret",
  };
  const missing = "Configure the private artifact connection.";
  const misplaced = "Keep database backup credentials on the backup broker.";
  for (const check of [productionRuntimeBlockers, productionBlockers]) {
    assert.ok(!check(connection).includes(missing));
    for (const key of Object.keys(connection)) {
      assert.ok(check({ ...connection, [key]: "" }).includes(missing));
    }
    assert.ok(
      check({
        ...connection,
        ARTIFACT_ENDPOINT: "http://127.0.0.1:8080",
      }).includes(missing),
    );
    for (const key of [
      "POSTGRES_BACKUP_ACCESS_KEY",
      "POSTGRES_BACKUP_SECRET",
      "POSTGRES_RECOVERY_KEYS",
    ]) {
      assert.ok(check({ ...connection, [key]: "private" }).includes(misplaced));
    }
  }
});

test("the console requires a session password, WorkOS, GitHub OAuth and push credentials", () => {
  const credentials = {
    WORKOS_CLIENT_ID: "client_fixture",
    WORKOS_API_KEY: "fixture-only",
    WORKOS_COOKIE_PASSWORD: "x".repeat(32),
    GITHUB_APP_CLIENT_ID: "fixture-client",
    GITHUB_APP_CLIENT_SECRET: "fixture-oauth",
    GITHUB_APP_WEBHOOK_SECRET: "fixture-webhook",
  };
  const reason = "Complete GitHub App authorization and signed push delivery.";
  const workos = "Configure WorkOS sign-in and the session password.";
  const shared = productionRuntimeBlockers({});
  assert.ok(!shared.includes(reason));
  assert.ok(!shared.includes(workos));
  assert.ok(
    shared.includes("Configure the independent control authority cluster."),
  );
  assert.deepEqual(
    productionBlockers({
      ...credentials,
      RESEND_WEBHOOK_SECRET: "whsec_" + "a".repeat(32),
    }),
    shared,
  );

  for (const key of Object.keys(credentials)) {
    const incomplete = { ...credentials };
    delete incomplete[key];
    assert.ok(
      productionBlockers(incomplete).includes(
        key.startsWith("WORKOS_") ? workos : reason,
      ),
      key,
    );
  }
  assert.ok(
    productionBlockers({
      ...credentials,
      WORKOS_COOKIE_PASSWORD: "short",
    }).includes(workos),
  );
});

test("a staged private console cannot pass the public release check by adding credentials", (t) => {
  const previous = activation.publicWorkloads;
  const profiles = hardware.profiles;
  t.after(() => {
    activation.publicWorkloads = previous;
    hardware.profiles = profiles;
  });
  activation.publicWorkloads = false;
  hardware.profiles = [];
  const blockers = productionBlockers({
    WORKOS_API_KEY: "fixture-only",
    GITHUB_APP_CLIENT_SECRET: "fixture-only",
    GITHUB_APP_WEBHOOK_SECRET: "fixture-only",
    GITHUB_APP_CLIENT_ID: "fixture-only",
  });
  assert.ok(blockers.includes("Customer workloads are closed."));
  assert.ok(
    blockers.some((reason) =>
      reason.startsWith("Free needs measured hardware"),
    ),
  );
  assert.doesNotMatch(blockers.join("\n"), /fixture-only/);
});
