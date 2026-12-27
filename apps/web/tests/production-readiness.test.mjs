import assert from "node:assert/strict";
import { test } from "node:test";
import {
  productionBlockers,
  productionRuntimeBlockers,
  separateDatabases,
} from "../src/services/production-readiness.ts";
import { productionSites } from "../src/config/production-sites.ts";
import { customDomain } from "../src/services/domain-policy.ts";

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

test("only the console needs GitHub OAuth and webhook credentials", () => {
  const credentials = {
    GITHUB_APP_CLIENT_ID: "fixture-client",
    GITHUB_APP_CLIENT_SECRET: "fixture-oauth",
    GITHUB_APP_WEBHOOK_SECRET: "fixture-webhook",
  };
  const reason = "Complete GitHub App authorization and signed push delivery.";
  const shared = productionRuntimeBlockers({});
  assert.ok(!shared.includes(reason));
  assert.ok(
    shared.includes("Configure the independent control authority cluster."),
  );
  assert.deepEqual(productionBlockers(credentials), shared);

  for (const key of Object.keys(credentials)) {
    const incomplete = { ...credentials };
    delete incomplete[key];
    assert.ok(productionBlockers(incomplete).includes(reason), key);
  }
});

test("a staged private console cannot pass the public release check by adding credentials", () => {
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
