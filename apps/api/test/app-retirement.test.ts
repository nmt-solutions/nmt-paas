import {
  authorize,
  verificationKey,
} from "../../../tests/node-credentials.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { retirementDockerFixture } from "./fixtures/retirement-docker.js";

test("owner-scoped host cleanup preserves siblings, exposes partial failure, and repeats safely", async (t) => {
  const fixture = await retirementDockerFixture();
  t.after(fixture.close);
  Object.assign(process.env, {
    DOCKER_HOST: fixture.host,
    API_APP_PORT: "0",
    NODE_VERIFICATION_KEY: verificationKey,
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "1",
    REDIS_PASSWORD: "fixture-unused",
  });
  const { default: router } = await import("../src/router/v1/apps.router.js");
  const { requireApiAuth } =
    await import("../src/controllers/v1/authentication/auth.js");
  const app = express();

  app.use("/apps", requireApiAuth, router);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/apps/7/retire`;
  const owned = fixture.seed(7, 41);
  fixture.seed(8, 42);
  fixture.failures.add(owned);
  const send = async (
    key = "fixture-retirement-key",
    body: unknown = { deploymentIds: [41] },
  ) =>
    fetch(url, {
      method: "POST",
      headers: {
        Authorization:
          key === "fixture-retirement-key"
            ? await authorize(url, JSON.stringify(body))
            : "Bearer invalid",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  assert.equal((await send("foreign")).status, 401);
  assert.equal((await send(undefined, { deploymentIds: [-1] })).status, 400);
  let result = await (await send()).json();
  assert.equal(result.data.complete, false);
  assert.ok(!JSON.stringify(result).includes("fixture-host-secret"));
  fixture.failures.clear();
  for (let i = 0; i < 2; i++) {
    result = await (await send()).json();
    assert.equal(result.data.complete, true);
  }
  assert.deepEqual(
    (await fixture.docker.listContainers({ all: true })).map((item) => item.Id),
    ["runtime-42"],
  );
  const changed = fixture.seed(7, 51);
  fixture.changedOwnership.add(changed);
  result = await (await send(undefined, { deploymentIds: [51] })).json();
  assert.equal(result.data.complete, false);
  assert.ok(
    (await fixture.docker.listContainers({ all: true })).some(
      (item) => item.Id === changed,
    ),
  );
  fixture.changedOwnership.clear();
  fixture.disappear.add(changed);
  result = await (await send(undefined, { deploymentIds: [51] })).json();
  assert.equal(result.data.complete, true);
  fixture.seed(8, 61);
  result = await (await send(undefined, { deploymentIds: [61] })).json();
  assert.equal(result.data.complete, false);
  assert.ok(
    (await fixture.docker.listContainers({ all: true })).some(
      (item) => item.Id === "runtime-61",
    ),
  );

  // Exact pre-upgrade format from bb3f873: deterministic name and both labels,
  // with no role label. Domain matches alone never authorize deletion.
  const legacy = fixture.seed(7, 71, "legacy", {
    Labels: { "nmt.app-id": "7", "nmt.deployment-id": "71" },
  });
  const builder = fixture.seed(7, 72, "builder", {
    Names: ["/builder-72"],
    Labels: { "nmt.deployment-id": "72", "nmt.artifact": "builder" },
  });
  fixture.changedOwnership.add(legacy);
  result = await (await send(undefined, { deploymentIds: [71, 72] })).json();
  assert.equal(result.data.complete, false);
  assert.equal(
    (await fixture.docker.getContainer(legacy).inspect()).State.Running,
    true,
  );
  fixture.changedOwnership.delete(legacy);
  for (let i = 0; i < 2; i++) {
    result = await (await send(undefined, { deploymentIds: [71, 72] })).json();
    assert.equal(result.data.complete, true);
  }
  assert.ok(
    !(await fixture.docker.listContainers({ all: true })).some(
      (c) => c.Id === legacy,
    ),
  );
  assert.equal(
    (await fixture.docker.getContainer(builder).inspect()).State.Running,
    true,
  );
  for (const [id, labels, names] of [
    [
      "foreign-legacy",
      { "nmt.app-id": "8", "nmt.deployment-id": "73" },
      ["/deployment-73"],
    ],
    [
      "unverified",
      { "traefik.http.routers.deployment-74.rule": "Host(`fixture.invalid`)" },
      ["/deployment-74"],
    ],
    [
      "conflicting-role",
      {
        "nmt.app-id": "7",
        "nmt.deployment-id": "75",
        "nmt.artifact": "builder",
      },
      ["/deployment-75"],
    ],
    [
      "wrong-name",
      { "nmt.app-id": "7", "nmt.deployment-id": "76" },
      ["/other-76"],
    ],
  ] as const) {
    fixture.seed(7, 73, id, { Labels: { ...labels }, Names: [...names] });
  }
  result = await (
    await send(undefined, { deploymentIds: [73, 74, 75, 76] })
  ).json();
  assert.equal(result.data.complete, false);
  for (const id of [
    "foreign-legacy",
    "unverified",
    "conflicting-role",
    "wrong-name",
  ])
    assert.equal(
      (await fixture.docker.getContainer(id).inspect()).State.Running,
      true,
    );
});
