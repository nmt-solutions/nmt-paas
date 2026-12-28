import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import express from "express";
import {
  authorize,
  verificationKey,
  signingKey,
} from "../../../tests/node-credentials.mjs";
import { retirementDockerFixture } from "./fixtures/retirement-docker.js";

async function host(t: TestContext) {
  const fixture = await retirementDockerFixture();
  t.after(fixture.close);
  Object.assign(process.env, {
    API_APP_PORT: "0",
    API_KEY: "legacy",
    NODE_VERIFICATION_KEY: verificationKey,
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "1",
    REDIS_PASSWORD: "unused",
    DOCKER_HOST: fixture.host,
  });
  const { requireApiAuth } =
    await import("../src/controllers/v1/authentication/auth.js");
  const { retirementRouter } = await import("../src/router/v1/apps.router.js");
  const app = express();
  app.use("/api/v1/apps", requireApiAuth, retirementRouter(fixture.docker));
  const { nodeRouter } = await import("../src/router/v1/node.router.js");
  app.use("/api/v1/node", requireApiAuth, nodeRouter(fixture.docker));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}/api/v1`;
  return { fixture, origin };
}

for (const action of ["retirement", "stop"] as const) {
  test(
    `disconnecting during ${action} cancels the pending host inspection and preserves the runtime`,
    { timeout: 10_000 },
    async (t) => {
      const { fixture, origin } = await host(t);
      const id = fixture.seed(7, 41, command.runtimeId);
      fixture.info.Labels.push(`nmt.test-runtime.${command.targetId}=${id}`);
      const opened = new Promise<void>((resolve) => {
        fixture.heldInspections.set(id, resolve);
      });
      const url =
        origin + (action === "stop" ? "/node/operations" : "/apps/7/retire");
      const body = JSON.stringify(
        action === "stop" ? { ...command, action } : { deploymentIds: [41] },
      );
      const controller = new AbortController();
      const request = fetch(url, {
        method: "POST",
        headers: {
          authorization: await authorize(url, body),
          "content-type": "application/json",
        },
        signal: controller.signal,
        body,
      });
      await opened;
      controller.abort();
      await assert.rejects(request, { name: "AbortError" });
      for (let i = 0; i < 100 && fixture.heldInspections.has(id); i++) {
        await delay(10);
      }
      assert.equal(fixture.heldInspections.size, 0);
      assert.equal(
        (await fixture.docker.getContainer(id).inspect()).State.Running,
        true,
      );
    },
  );

  test(
    "a disconnected signed build context request releases the private staging operation",
    { timeout: 10000 },
    async (t) => {
      const { releaseBrokerRouter } =
        await import("../src/router/v1/release-broker.router.js");
      const app = express();
      const opened = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      app.use(
        releaseBrokerRouter(verificationKey, async (_request, signal) => {
          opened.resolve();
          await once(signal, "abort");
          closed.resolve();
          return null;
        }),
      );
      const server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const url = "http://127.0.0.1:" + address.port + "/releases/context";
      const body = JSON.stringify({
        ownerId: "owner",
        projectId: 1,
        serviceId: crypto.randomUUID(),
        environmentId: crypto.randomUUID(),
        challenge: crypto.randomUUID(),
        installationId: 2,
        rootDirectory: ".",
        installCommand: "",
        buildCommand: "",
        startCommand: "",
        release: {
          id: crypto.randomUUID(),
          repoId: 1,
          commit: "a".repeat(40),
          sourceDigest: "b".repeat(64),
          archiveLimit: 1024,
          unpackedLimit: 1024,
        },
      });
      const controller = new AbortController();
      const request = fetch(url, {
        method: "POST",
        headers: {
          authorization: await authorize(url, body),
          "content-type": "application/json",
        },
        body,
        signal: controller.signal,
      });
      await opened.promise;
      controller.abort();
      await assert.rejects(request, { name: "AbortError" });
      await closed.promise;
    },
  );
}

test("a node accepts one fresh grant for exactly the signed resource and body", async (t) => {
  const { fixture, origin } = await host(t);
  fixture.seed(7, 41);
  fixture.seed(8, 42);
  const path = "/apps/7/retire";
  const body = JSON.stringify({ deploymentIds: [41] });
  const send = async (authorization: string, data = body, route = path) =>
    (
      await fetch(origin + route, {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        body: data,
      })
    ).status;
  assert.equal(await send("Bearer legacy"), 401);
  const grant = await authorize(origin + path, body);
  assert.equal(await send(grant, body, "/apps/8/retire"), 401);
  assert.equal(await send(grant, JSON.stringify({ deploymentIds: [42] })), 401);
  assert.equal(
    await send("NMT " + crypto.randomUUID() + "." + "x".repeat(86)),
    401,
  );
  assert.deepEqual(
    (await fixture.docker.listContainers({ all: true })).map((item) => item.Id),
    ["runtime-41", "runtime-42"],
  );
  assert.equal(await send(grant), 200);
  assert.equal(await send(grant), 401);
  assert.deepEqual(
    (await fixture.docker.listContainers({ all: true })).map((item) => item.Id),
    ["runtime-42"],
  );
});

const command = {
  hostId: "test-host",
  targetId: "977aec51-b5bb-4189-8efa-65e26f128c41",
  ownerId: "user_owner",
  appId: 7,
  deploymentId: 41,
  runtimeId: "a".repeat(64),
  action: "inspect" as const,
  operationId: crypto.randomUUID(),
};
test("only the approved test runtime can be stopped, inspected and started through the private SDK", async (t) => {
  const { fixture, origin } = await host(t);
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: origin,
  });
  const { operateRuntime, nodeCapabilities } =
    await import("@repo/api-sdk/node-operation");
  const { Effect } = await import("effect");
  const operate = (action: "inspect" | "start" | "stop", overrides = {}) =>
    Effect.runPromise(
      operateRuntime({
        ...command,
        action,
        operationId: crypto.randomUUID(),
        ...overrides,
      }),
    );
  assert.deepEqual(await Effect.runPromise(nodeCapabilities()), {
    version: 1,
    operations: ["inspect", "start", "stop", "logs", "maintenance"],
    publicWorkloads: false,
  });
  const id = fixture.seed(7, 41, command.runtimeId);
  const other = fixture.seed(8, 42, "b".repeat(64));
  fixture.info.Labels.push(`nmt.test-runtime.${command.targetId}=${id}`);
  assert.equal(await operate("inspect"), "running");
  for (const overrides of [
    { ownerId: "foreign" },
    { appId: 8 },
    { hostId: "wrong" },
    { runtimeId: other },
    { deploymentId: 42 },
  ]) {
    assert.equal(await operate("stop", overrides), "denied");
  }
  assert.equal(
    (await fixture.docker.getContainer(id).inspect()).State.Running,
    true,
  );
  fixture.lostChanges.add(id);
  assert.equal(await operate("stop"), "unknown");
  assert.equal(
    (await fixture.docker.getContainer(id).inspect()).State.Running,
    false,
  );
  assert.equal(await operate("inspect"), "stopped");
  assert.equal(await operate("start"), "running");
  assert.equal(await operate("stop"), "stopped");
  assert.equal(
    (await fixture.docker.getContainer(id).inspect()).State.Running,
    false,
  );
  assert.equal(
    (await fixture.docker.getContainer(other).inspect()).State.Running,
    true,
  );
  assert.equal(await operate("start"), "running");
  assert.equal(
    (await fixture.docker.getContainer(id).inspect()).State.Running,
    true,
  );
});
test("even signed requests cannot select host resources or change a runtime specification", async (t) => {
  const { fixture, origin } = await host(t);
  const id = fixture.seed(7, 41, command.runtimeId);
  fixture.info.Labels.push(`nmt.test-runtime.${command.targetId}=${id}`);
  const url = origin + "/node/operations";
  for (const override of [
    { runtime: "runc" },
    { mounts: [] },
    { devices: [] },
    { shell: "id" },
    { action: "maas" },
    { action: "remove" },
    { path: "/" },
    { action: "exec" },
  ]) {
    const body = JSON.stringify({ ...command, action: "stop", ...override });
    const result = await fetch(url, {
      method: "POST",
      headers: {
        authorization: await authorize(url, body),
        "content-type": "application/json",
      },
      body,
    });
    assert.equal(result.status, 400);
  }
  assert.equal(
    (await fixture.docker.getContainer(id).inspect()).State.Running,
    true,
  );
});

test("the isolated broker signs its readiness and refuses context while waiting", async (t) => {
  const { releaseBrokerServer } =
    await import("../src/router/v1/release-broker.router.js");
  const peer = generateKeyPairSync("ed25519");
  const { server, drain } = releaseBrokerServer(
    verificationKey,
    null,
    peer.privateKey,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await drain();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const path = "/releases/context";
  const url = "http://127.0.0.1:" + address.port + path;
  assert.equal((await fetch(url, { method: "HEAD" })).status, 400);
  const nonce = randomBytes(32).toString("hex");
  const reply = await fetch(url, {
    method: "HEAD",
    headers: { "NMT-Nonce": nonce },
  });
  assert.equal(reply.status, 204);
  assert.equal(reply.headers.get("NMT-Source-State"), "waiting");
  const id = reply.headers.get("NMT-Challenge");
  const proof = Buffer.from(reply.headers.get("NMT-Peer")!, "base64url");
  const message = (state: string) =>
    Buffer.from(["nmt-source-v1", nonce, id, path, state].join("\n"));
  assert.ok(verify(null, message("waiting"), peer.publicKey, proof));
  assert.ok(!verify(null, message("ready"), peer.publicKey, proof));
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 401);
});

test("the private release broker rejects unsigned, malformed and replayed requests without reflecting their contents", async (t) => {
  const { releaseBrokerRouter } =
    await import("../src/router/v1/release-broker.router.js");
  const app = express();
  app.use(releaseBrokerRouter(verificationKey, async () => null));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/releases/context";
  const body = JSON.stringify({
    repository: "private-source",
    token: crypto.randomUUID(),
  });
  const send = (authorization: string) =>
    fetch(url, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body,
    });
  assert.equal((await send("Bearer legacy")).status, 401);
  const grant = await authorize(url, body);
  const response = await send(grant);
  assert.equal(response.status, 400);
  assert.equal(await response.text(), "");
  assert.equal((await send(grant)).status, 401);
});
