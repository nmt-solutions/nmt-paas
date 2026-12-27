import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { json } from "node:stream/consumers";
import { Effect } from "effect";
import axios from "axios";
import {
  bootstrapPost,
  checkWorkloadTunnel,
  workloadPost,
} from "../src/node-request";
import { testNode } from "../../../tests/preflight-fixture";
import {
  fixtureChallenge,
  signingKey,
} from "../../../tests/node-credentials.mjs";

test("the workload tunnel authenticates Access and the enrolled manager before any grant", async (t) => {
  const previous = process.env;
  const settings: NodeJS.ProcessEnv = { ...previous };
  process.env = settings;
  t.after(() => {
    process.env = previous;
  });
  const peer = generateKeyPairSync("ed25519");
  const provisioner = generateKeyPairSync("ed25519");
  const publicKey = peer.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const cloudflare = {
    origin: "https://workloads.nmtsolutions.in",
    clientId: "test-client",
    clientSecret: "test-credential",
  };
  const route = {
    publicKey,
    signingKey,
    baseUrl: "http://127.0.0.1:18082/api/v1",
    provisionerKey: provisioner.privateKey
      .export({ format: "der", type: "pkcs8" })
      .toString("base64"),
    cloudflare,
  };
  settings.WORKLOAD_NODE_CONNECTIONS = JSON.stringify([route]);
  const signal = AbortSignal.timeout(5000);
  let anonymousStatus = 403;
  let wrongPeer = false;
  const calls: string[] = [];
  const previousAdapter = axios.defaults.adapter;
  t.after(() => {
    axios.defaults.adapter = previousAdapter;
  });
  axios.defaults.adapter = async (config) => {
    assert.equal(config.method, "head");
    assert.equal(config.proxy, false);
    assert.equal(config.maxRedirects, 0);
    const url = new URL(config.url!);
    assert.equal(url.origin, cloudflare.origin);
    assert.equal(config.data, undefined);
    assert.equal(config.headers.has("Authorization"), false);
    const nonce = config.headers.get("NMT-Nonce");
    const response = { config, statusText: "", data: null };
    if (!nonce) {
      assert.equal(config.headers.has("CF-Access-Client-Secret"), false);
      calls.push("anonymous");
      return { ...response, status: anonymousStatus, headers: {} };
    }
    calls.push(url.pathname);
    assert.equal(
      config.headers.get("CF-Access-Client-Id"),
      cloudflare.clientId,
    );
    assert.equal(
      config.headers.get("CF-Access-Client-Secret"),
      cloudflare.clientSecret,
    );
    const id = randomUUID();
    const message = ["nmt-peer-v1", nonce, id, url.pathname].join("\n");
    const proof = sign(
      null,
      Buffer.from(message),
      wrongPeer ? provisioner.privateKey : peer.privateKey,
    );
    return {
      ...response,
      status: 204,
      headers: { "nmt-challenge": id, "nmt-peer": proof.toString("base64url") },
    };
  };
  await checkWorkloadTunnel(signal);
  assert.deepEqual(calls, ["anonymous", "/api/v1/node/preflight"]);
  const task = () =>
    workloadPost("/node/tasks", { value: "private" }, publicKey, signal);
  const requests = [
    await task(),
    await bootstrapPost({}, publicKey, route.baseUrl, signal),
  ];
  for (const request of requests) {
    assert.equal(request.maxRedirects, 0);
    assert.equal(request.proxy, false);
    assert.equal(request.headers["CF-Access-Client-Id"], cloudflare.clientId);
    assert.equal(
      request.headers["CF-Access-Client-Secret"],
      cloudflare.clientSecret,
    );
    assert.match(request.headers.Authorization, /^NMT /);
  }
  assert.equal(requests[0]!.url, cloudflare.origin + "/api/v1/node/tasks");
  assert.equal(requests[1]!.url, cloudflare.origin + "/api/v1/node/bootstrap");
  wrongPeer = true;
  await assert.rejects(task(), /identity/);
  await assert.rejects(checkWorkloadTunnel(signal), /identity/);
  anonymousStatus = 204;
  await assert.rejects(checkWorkloadTunnel(signal), /policy/);
  assert.equal(calls.at(-1), "anonymous");

  const count = calls.length;
  for (const invalid of [
    { ...route, baseUrl: "http://127.0.0.1:18081/api/v1" },
    {
      ...route,
      cloudflare: {
        ...cloudflare,
        origin: "https://release-ssh.nmtsolutions.in",
      },
    },
    { ...route, cloudflare: { ...cloudflare, clientSecret: "" } },
    { ...route, cloudflare: { ...cloudflare, clientId: "bad\nheader" } },
  ]) {
    settings.WORKLOAD_NODE_CONNECTIONS = JSON.stringify([invalid]);
    await assert.rejects(task(), /Invalid private node connections/);
  }
  assert.equal(calls.length, count);
});

test("loading the console needs no node credentials and invalid credentials send no requests", async (t) => {
  const previous = process.env;
  const settings: NodeJS.ProcessEnv = {
    ...previous,
    DOTENV_CONFIG_PATH: "__no_dev_environment__",
  };
  delete settings.API_BASE_URL;
  delete settings.NODE_SIGNING_KEY;
  process.env = settings;
  t.after(() => {
    process.env = previous;
  });
  const { nodeCapabilities } = await import("../src/node-operation");
  const capabilities = () => Effect.runPromise(nodeCapabilities());
  assert.equal(await capabilities(), null);

  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(401).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  settings.API_BASE_URL = `http://127.0.0.1:${address.port}/api/v1`;
  assert.equal(await capabilities(), null);
  settings.NODE_SIGNING_KEY = "invalid";
  assert.equal(await capabilities(), null);
  assert.equal(requests, 0);
});

test("stop receipts must confirm the same action, operation and runtime, without redirects", async (t) => {
  const command = {
    operationId: crypto.randomUUID(),
    targetId: crypto.randomUUID(),
    ownerId: "test-owner",
    hostId: "test-host",
    appId: 3,
    deploymentId: 31,
    runtimeId: "a".repeat(64),
    action: "stop" as const,
  };
  let reply: object | null = null;
  const server = createServer(async (req, res) => {
    if (fixtureChallenge(req, res)) return;
    assert.equal(req.url, "/api/v1/node/operations");
    assert.ok(req.headers.authorization?.startsWith("NMT "));
    assert.deepEqual(await json(req), command);
    if (reply === null) {
      res.writeHead(307, { location: "/other" }).end();
      return;
    }
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  const { operateRuntime } = await import("../src/node-operation");
  const stop = () => Effect.runPromise(operateRuntime(command));
  assert.equal(await stop(), "unknown");
  for (const mismatch of [
    { action: "inspect" },
    { state: "running" },
    { operationId: crypto.randomUUID() },
    { runtimeId: "b".repeat(64) },
    { hostId: "foreign" },
    { ownerId: "other" },
    { diagnostic: "private" },
  ]) {
    reply = { ...command, state: "stopped", ...mismatch };
    assert.equal(await stop(), "unknown");
  }
  reply = { ...command, state: "stopped" };
  assert.equal(await stop(), "stopped");
});

test("preflight accepts only a fresh receipt signed by the pinned host for that exact enrollment", async (t) => {
  const node = testNode();
  const scope = {
    nodeId: crypto.randomUUID(),
    hostId: "1".repeat(64),
    ownerId: "user_owner",
    action: "enroll" as const,
    challenge: crypto.randomUUID(),
  };
  let reply: object = node.sign(scope);
  const server = createServer(async (req, res) => {
    if (node.challenge(req, res)) return;
    assert.equal(req.url, "/api/v1/node/preflight");
    assert.ok(req.headers.authorization?.startsWith("NMT "));
    assert.deepEqual(await json(req), scope);
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  const { requestPreflight } = await import("../src/node-preflight");
  const check = () =>
    Effect.runPromise(requestPreflight(scope, node.publicKey));
  assert.deepEqual(await check(), reply);
  for (const invalid of [
    { report: node.sign(scope).report },
    testNode().sign(scope),
    node.sign({ ...scope, challenge: crypto.randomUUID() }),
    node.sign({ ...scope, ownerId: "user_other" }),
    node.sign({ ...scope, hostId: "a".repeat(64) }),
    node.sign({ ...scope, action: "check" }),
    { ...node.sign(scope), report: node.sign(scope).report + " " },
    { ...node.sign(scope), diagnostic: "untrusted" },
  ]) {
    reply = invalid;
    assert.equal(await check(), null);
  }
});

function taskCommand() {
  return {
    action: "start" as const,
    operationId: crypto.randomUUID(),
    nodeId: crypto.randomUUID(),
    operatorId: "operator",
    hostId: "a".repeat(64),
    bundleDigest: "b".repeat(64),
    ownerId: "user",
    projectId: 1,
    serviceId: crypto.randomUUID(),
    environmentId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    workload: "task-attempt" as const,
    executionId: crypto.randomUUID(),
    volumeId: crypto.randomUUID(),
    generation: 2,
    sequence: 1,
    leaseIssuedAt: 1,
    leaseExpiresAt: 300001,
    issuedAt: 1,
    expiresAt: 120001,
    cpuMillicores: 500,
    memoryBytes: 256000000,
    storageBytes: 256000000,
    hostCpuMillicores: 750,
    hostMemoryBytes: 1329741824,
    filesystemBytes: 67108864,
    maxPids: 128,
    maxOpenFiles: 1024,
    logRate: 100000,
    logBytes: 10000000,
  };
}

test("a task assignment can reach only its independently authenticated private node", async (t) => {
  const previous = process.env;
  process.env = { ...previous };
  t.after(() => {
    process.env = previous;
  });
  const received: string[] = [];
  async function listener(name: string) {
    const manager = generateKeyPairSync("ed25519");
    const node = testNode();
    const server = createServer(async (req, res) => {
      if (node.challenge(req, res)) return;
      received.push(name);
      const [nonce, signature] = req.headers.authorization!.slice(4).split(".");
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part);
      const prefix = "nmt-v1\n" + nonce + "\nPOST\n" + req.url + "\n";
      const valid = verify(
        null,
        Buffer.concat([Buffer.from(prefix), ...parts]),
        manager.publicKey,
        Buffer.from(signature!, "base64url"),
      );
      res.writeHead(valid ? 204 : 403).end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return {
      baseUrl: "http://127.0.0.1:" + address.port + "/api/v1",
      publicKey: node.publicKey,
      signingKey: manager.privateKey
        .export({ type: "pkcs8", format: "der" })
        .toString("base64"),
    };
  }
  const first = await listener("first");
  const second = await listener("second");
  const { taskExchange } = await import("../src/node-execution");
  const command = {
    ...taskCommand(),
    release: {
      id: crypto.randomUUID(),
      repoId: 123,
      commit: "a".repeat(40),
      sourceDigest: "4".repeat(64),
      archiveLimit: 20000000000,
      unpackedLimit: 40000000000,
      image: "sha256:" + "5".repeat(64),
    },
  };
  const send = () =>
    Effect.runPromise(
      taskExchange(
        {
          command,
          bootId: crypto.randomUUID(),
          credentialId: "7".repeat(64),
          publicKey: second.publicKey,
        },
        { payload: "synthetic" },
      ),
    );
  Object.assign(process.env, {
    NODE_SIGNING_KEY: first.signingKey,
    API_BASE_URL: first.baseUrl,
    WORKLOAD_NODE_CONNECTIONS: JSON.stringify([first, second]),
  });
  await send();
  assert.deepEqual(received, ["second"]);
  for (const invalid of [
    [first],
    [second, second],
    [first, { ...second, signingKey: first.signingKey }],
    [{ ...second, baseUrl: second.baseUrl.replace("127.0.0.1", "127.1") }],
    [{ ...second, baseUrl: first.baseUrl }],
  ]) {
    Object.assign(process.env, {
      WORKLOAD_NODE_CONNECTIONS: JSON.stringify(invalid),
    });
    await assert.rejects(send());
  }
  assert.deepEqual(received, ["second"]);
});

test("the private task channel carries a full Pro input together with a full checkpoint", async (t) => {
  const node = testNode();
  const server = createServer(async (req, res) => {
    if (node.challenge(req, res)) return;
    assert.equal(req.url, "/api/v1/node/tasks");
    assert.ok(req.headers.authorization?.startsWith("NMT "));
    const { assignment } = (await json(req)) as { assignment: string };
    const job = JSON.parse(Buffer.from(assignment, "base64").toString("utf8"));
    assert.equal(job.payload.length, 3999998);
    assert.equal(job.checkpoint.length, 999998);
    res.writeHead(204).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  const { taskExchange } = await import("../src/node-execution");
  const command = {
    ...taskCommand(),
    release: {
      id: crypto.randomUUID(),
      repoId: 123,
      commit: "a".repeat(40),
      sourceDigest: "4".repeat(64),
      archiveLimit: 20000000000,
      unpackedLimit: 40000000000,
      image: "sha256:" + "5".repeat(64),
    },
  };
  await Effect.runPromise(
    taskExchange(
      {
        command,
        bootId: crypto.randomUUID(),
        credentialId: "7".repeat(64),
        publicKey: node.publicKey,
      },
      { payload: "p".repeat(3999998), checkpoint: "c".repeat(999998) },
    ),
  );
});

test("execution receipts require the right node, scope, independent identities and proof of cleanup", async (t) => {
  const approved = testNode();
  const rogue = testNode();
  const command = taskCommand();
  let reply = rogue.execute(command);
  const server = createServer(async (req, res) => {
    if (approved.challenge(req, res)) return;
    assert.equal(req.url, "/api/v1/node/executions");
    assert.ok(req.headers.authorization?.startsWith("NMT "));
    await json(req);
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify(reply));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: signingKey,
    API_BASE_URL: `http://127.0.0.1:${address.port}/api/v1`,
  });
  const { requestExecution } = await import("../src/node-execution");
  const start = () =>
    Effect.runPromise(requestExecution(command, approved.publicKey));
  assert.equal(await start(), null);
  reply = approved.execute({ ...command, volumeId: crypto.randomUUID() });
  assert.equal(await start(), null);
  reply = approved.execute(command);
  assert.equal((await start())?.state, "running");
  for (const change of [
    { generation: 1 },
    { sequence: 2 },
    { leaseIssuedAt: 30001, leaseExpiresAt: 330001 },
  ]) {
    reply = approved.execute({ ...command, ...change });
    assert.equal(await start(), null);
  }
  const oversized = { ...command, leaseExpiresAt: 300002 };
  reply = approved.execute(oversized);
  assert.equal(
    await Effect.runPromise(requestExecution(oversized, approved.publicKey)),
    null,
  );
  const stop = {
    ...command,
    sequence: 2,
    action: "stop" as const,
    operationId: crypto.randomUUID(),
  };
  assert.equal(
    await Effect.runPromise(requestExecution(stop, approved.publicKey)),
    null,
  );
  reply = approved.execute(stop);
  assert.deepEqual(
    await Effect.runPromise(requestExecution(stop, approved.publicKey)),
    { state: "stopped", cleaned: true },
  );
  const shared = { ...command, volumeId: command.executionId };
  reply = approved.execute(shared);
  assert.equal(
    await Effect.runPromise(requestExecution(shared, approved.publicKey)),
    null,
  );
});

test("existing host bootstrap needs a separate grant on the exact approved tunnel and a matching signed receipt", async (t) => {
  const { existingHostFixture } =
    await import("../../../tests/existing-host-fixture");
  const host = await existingHostFixture();
  t.after(host.close);
  const previous = process.env;
  process.env = {
    ...previous,
    DOTENV_CONFIG_PATH: "__no_dev_environment__",
    WORKLOAD_NODE_CONNECTIONS: JSON.stringify([host.route]),
  };
  t.after(() => {
    process.env = previous;
  });
  const { exchangeBootstrap } = await import("../src/node-bootstrap");
  const scope = {
    ...host.approval,
    operationId: crypto.randomUUID(),
    action: "prepare" as const,
    challenge: crypto.randomUUID(),
  };
  const send = (input = scope, endpoint = host.route.baseUrl) =>
    Effect.runPromise(exchangeBootstrap(input, host.node.publicKey, endpoint));

  for (const invalid of [
    { template: "shell" },
    { script: "unapproved" },
    { path: "/tmp" },
    { hostId: "wrong" },
  ]) {
    assert.equal(await send({ ...scope, ...invalid }), null);
  }
  assert.equal(await send(scope, "http://127.0.0.1:1/api/v1"), null);
  host.misdirected = true;
  assert.equal(await send(), null);
  host.misdirected = false;
  assert.equal(host.operation, undefined);
  assert.equal(await send(), "prepared");
  assert.equal(host.operation, scope.operationId);
  host.staleReply = true;
  assert.equal(await send({ ...scope, challenge: crypto.randomUUID() }), null);
});
