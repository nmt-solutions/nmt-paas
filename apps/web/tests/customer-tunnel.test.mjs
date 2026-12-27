import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { listenHosted } from "../src/services/attachment-listeners.ts";
import { domainTLS } from "../test/console/domain-tls.ts";

test("a dedicated tunnel can only use a verified numbered hostname and its current guest", async (t) => {
  const hostname = "app1.nmtsolutions.in";
  const tunnel = randomUUID();
  const listener = new AbortController();
  const guest = new AbortController();
  t.after(() => listener.abort());
  const binding = {
    id: randomUUID(),
    projectId: 1,
    serviceId: randomUUID(),
    ownerId: "test-owner",
    environmentId: randomUUID(),
    managed: true,
    kind: "frontend",
  };
  let verified = false;
  const pool = {
    async query() {
      return { rows: verified ? [binding] : [] };
    },
  };
  const target = {
    ...binding,
    port: 3000,
    signal: guest.signal,
    guest: {
      executionId: randomUUID(),
      generation: 1,
      releaseId: randomUUID(),
      image: "sha256:" + "a".repeat(64),
    },
    open: () =>
      assert.fail("configuring ingress must not connect to the guest"),
  };
  const policy = {
    verification: true,
    routing: true,
    consoleHost: "deploy.nmtsolutions.in",
    hostedZone: "nmtsolutions.in",
    reservedZones: ["nmtsolutions.in"],
    trustedProxies: [],
    proofHours: 24,
    ports: { frontend: 3000, backend: 8080 },
  };
  const activation = { publicWorkloads: true };
  const serving = { ...target.guest, port: target.port };
  const site = await listenHosted(
    pool,
    activation,
    policy,
    [target],
    () => Effect.succeed(serving),
    domainTLS([hostname]),
    listener.signal,
  );
  const route = () => site.cloudflareRoute(hostname, tunnel);
  await assert.rejects(route);
  verified = true;
  for (const other of ["deploy", "app2", "app0", "*"]) {
    await assert.rejects(
      site.cloudflareRoute(other + ".nmtsolutions.in", tunnel),
    );
  }
  await assert.rejects(site.cloudflareRoute(hostname, "wrong"));
  binding.managed = false;
  await assert.rejects(route);
  binding.managed = true;
  serving.generation++;
  await assert.rejects(route);
  serving.generation--;
  const plan = await route();
  assert.equal(plan.bindingId, binding.id);
  assert.deepEqual(plan.record, {
    name: hostname,
    type: "CNAME",
    proxied: true,
    content: tunnel + ".cfargotunnel.com",
  });
  assert.deepEqual(plan.config.ingress, [
    {
      hostname,
      service: "https://127.0.0.1:" + site.port,
      originRequest: { originServerName: hostname, noTLSVerify: false },
    },
    { service: "http_status:404" },
  ]);
  activation.publicWorkloads = false;
  await assert.rejects(route);
  activation.publicWorkloads = true;
  guest.abort();
  assert.equal(plan.signal.aborted, true);
  await assert.rejects(route);
  listener.abort();
  await assert.rejects(route);
});
