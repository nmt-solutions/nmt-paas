import {
  authorize,
  verificationKey,
} from "../../../tests/node-credentials.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import express from "express";
import { retirementDockerFixture } from "./fixtures/retirement-docker.js";
import { initializationRouter } from "../src/router/v1/initialization.router.js";

const targetId = "977aec51-b5bb-4189-8efa-65e26f128c41";
const runtime = "a".repeat(64);
const sibling = "b".repeat(64);
const builder = "c".repeat(64);
const image = "sha256:" + "d".repeat(64);
const scope = {
  targetId,
  hostId: "test-host",
  apps: [{ id: 3, deployments: [31] }],
  artifacts: [
    { kind: "runtime", id: runtime, deploymentId: 31 },
    { kind: "builder", id: builder, deploymentId: 31 },
    { kind: "image", id: image, deploymentId: 31 },
  ],
};

async function isolatedHost(t: TestContext) {
  const fixture = await retirementDockerFixture();
  t.after(fixture.close);
  fixture.info.Labels.push(
    `nmt.disposable-target.${targetId}=3304f18096940685a5a3ff20e7cf6d3ed3b8fedae92956791d175781e2c1e6b1`,
  );
  fixture.seed(3, 31, runtime);
  fixture.seed(4, 41, sibling);
  fixture.seed(3, 31, builder, {
    Names: ["/builder-31"],
    Labels: { "nmt.deployment-id": "31", "nmt.artifact": "builder" },
  });
  fixture.images.set(image, {
    Id: image,
    Labels: { "nmt.deployment-id": "31", "nmt.artifact": "image" },
    RepoTags: ["ghcr.io/nmt/31:31"],
  });
  Object.assign(process.env, {
    API_APP_PORT: "0",
    NODE_VERIFICATION_KEY: verificationKey,
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "1",
    REDIS_PASSWORD: "unused",
  });
  const { requireApiAuth } =
    await import("../src/controllers/v1/authentication/auth.js");
  const app = express();
  app.use(requireApiAuth, initializationRouter(fixture.docker));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const send = async (
    action: string,
    body: unknown = scope,
    key = "initialization-fixture",
    signal?: AbortSignal,
  ) =>
    fetch(`http://127.0.0.1:${address.port}/${action}`, {
      method: "POST",
      signal,
      headers: {
        Authorization:
          key === "initialization-fixture"
            ? await authorize(
                `http://127.0.0.1:${address.port}/${action}`,
                JSON.stringify(body),
              )
            : "Bearer invalid",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  return { ...fixture, send };
}

test("the verified host removes only the approved immutable artifacts and confirms absence on replay", async (t) => {
  const host = await isolatedHost(t);
  assert.equal((await host.send("remove", scope, "other")).status, 401);
  const before = await host.send("inspect");
  assert.equal(before.status, 200);
  assert.deepEqual(
    (await before.json()).remaining.sort(),
    [runtime, builder, image].sort(),
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const after = await host.send("remove");
    assert.equal(after.status, 200);
    assert.deepEqual(await after.json(), {
      targetId,
      hostId: "test-host",
      remaining: [],
      retainedContainers: 1,
      retainedVolumes: 1,
    });
  }
  assert.deepEqual(
    (await host.docker.listContainers({ all: true })).map((item) => item.Id),
    [sibling],
  );
  assert.deepEqual(await host.docker.listImages(), []);
  assert.deepEqual((await host.docker.listVolumes()).Volumes, [
    { Name: "finance-db" },
  ]);
});

test("the host rejects a mismatched daemon, unapproved scope or replacement without removing siblings", async (t) => {
  const host = await isolatedHost(t);
  const rejected = async (body: unknown) => {
    const response = await host.send("remove", body);
    assert.equal(response.status, 409);
    assert.doesNotMatch(await response.text(), /fixture-host-secret/);
  };
  await rejected({ ...scope, hostId: "wrong-host" });
  await rejected({
    ...scope,
    targetId: "1332159a-3e5a-4207-b6a7-b84065ff5269",
  });
  await rejected({ ...scope, apps: [] });
  await rejected({
    ...scope,
    artifacts: [{ kind: "runtime", id: "deployment-31", deploymentId: 31 }],
  });
  await rejected({
    ...scope,
    artifacts: [{ kind: "runtime", id: sibling, deploymentId: 31 }],
  });
  host.changedOwnership.add(runtime);
  await rejected(scope);
  host.changedOwnership.clear();
  const replacement = host.seed(3, 31, "e".repeat(64));
  await rejected(scope);
  assert.deepEqual(
    (await host.docker.listContainers({ all: true })).map((item) => item.Id),
    [runtime, sibling, builder, replacement],
  );
});

test("partial cleanup reports pending IDs, preserves shared images and recovers after a lost acknowledgement", async (t) => {
  const host = await isolatedHost(t);
  host.failures.add(runtime);
  host.images.get(image)!.RepoTags.push("shared:keep");
  const partial = await host.send("remove");
  assert.equal(partial.status, 200);
  assert.deepEqual((await partial.json()).remaining, [runtime, image]);
  assert.deepEqual(
    (await host.docker.listContainers({ all: true })).map((item) => item.Id),
    [runtime, sibling],
  );
  assert.equal((await host.docker.listImages()).length, 1);
  host.failures.clear();
  host.disappear.add(runtime);
  host.images.get(image)!.RepoTags.pop();
  const repaired = await host.send("remove");
  assert.deepEqual((await repaired.json()).remaining, []);
});

test("a signed request cannot reuse an approved target ID for another valid NMT inventory", async (t) => {
  const host = await isolatedHost(t);
  const substituted = {
    ...scope,
    apps: [{ id: 4, deployments: [41] }],
    artifacts: [{ kind: "runtime", id: sibling, deploymentId: 41 }],
  };
  assert.equal((await host.send("remove", substituted)).status, 409);
  assert.equal(
    (await host.docker.getContainer(sibling).inspect()).State.Running,
    true,
  );
});

test("a malformed daemon inventory cannot confirm removal or authorize host writes", async (t) => {
  const host = await isolatedHost(t);
  host.seed(9, 91, "truncated-id");
  const response = await host.send("remove");
  assert.equal(response.status, 409);
  assert.equal(
    (await host.docker.getContainer(runtime).inspect()).State.Running,
    true,
  );
});

test(
  "disconnect during approved cleanup releases the inspection and leaves artifacts intact",
  { timeout: 10000 },
  async (t) => {
    const host = await isolatedHost(t);
    const controller = new AbortController();
    const opened = new Promise<void>((resolve) => {
      host.heldInspections.set(runtime, resolve);
    });
    const request = host.send("remove", scope, undefined, controller.signal);
    await opened;
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
    for (let i = 0; i < 100 && host.heldInspections.has(runtime); i++) {
      await delay(10);
    }
    assert.equal(host.heldInspections.size, 0);
    const report = await host.send("inspect");
    assert.deepEqual(
      (await report.json()).remaining.sort(),
      [runtime, builder, image].sort(),
    );
  },
);
