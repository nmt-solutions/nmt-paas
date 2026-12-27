import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import { text } from "node:stream/consumers";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import axios from "axios";
import { checkSourceBroker, contextPost } from "../src/node-request";
import { Effect } from "effect";
import { testNode } from "../../../tests/preflight-fixture";
import {
  fixtureChallenge,
  signingKey,
} from "../../../tests/node-credentials.mjs";
import {
  prepareBuildContext,
  requestExecutionProof,
} from "../src/node-execution";

test("source custody requires the dedicated tunnel and a fresh signed ready response", async (t) => {
  const previous = process.env;
  const previousAdapter = axios.defaults.adapter;
  const env: NodeJS.ProcessEnv = { ...previous };
  process.env = env;
  t.after(() => {
    process.env = previous;
    axios.defaults.adapter = previousAdapter;
  });
  const peer = generateKeyPairSync("ed25519");
  const client = generateKeyPairSync("ed25519");
  const origin = "https://source-build.nmtsolutions.in";
  const connection = {
    origin,
    clientId: "source-only",
    clientSecret: "source-credential",
    publicKey: peer.publicKey
      .export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("hex"),
  };
  const manager = {
    publicKey: testNode().publicKey,
    baseUrl: "http://127.0.0.1:18082/api/v1",
    signingKey,
    cloudflare: {
      origin: "https://workloads.nmtsolutions.in",
      clientId: "manager",
      clientSecret: "manager-credential",
    },
  };
  delete env.RELEASE_BROKER_URL;
  env.WORKLOAD_NODE_CONNECTIONS = JSON.stringify([manager]);
  env.RELEASE_BROKER_SIGNING_KEY = client.privateKey
    .export({ type: "pkcs8", format: "der" })
    .toString("base64");
  env.RELEASE_BROKER_CONNECTION = JSON.stringify(connection);
  const signal = AbortSignal.timeout(5000);
  const path = "/releases/context";
  let state = "waiting";
  let tamper = false;
  let requests = 0;
  axios.defaults.adapter = async (config) => {
    requests++;
    assert.equal(config.method, "head");
    assert.equal(config.url, origin + path);
    assert.equal(config.data, undefined);
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.proxy, false);
    const reply = { config, data: null, statusText: "" };
    const nonce = config.headers.get("NMT-Nonce");
    if (!nonce) {
      assert.equal(config.headers.has("CF-Access-Client-Secret"), false);
      return { ...reply, status: 403, headers: {} };
    }
    assert.equal(
      config.headers.get("CF-Access-Client-Id"),
      connection.clientId,
    );
    assert.equal(
      config.headers.get("CF-Access-Client-Secret"),
      connection.clientSecret,
    );
    const id = randomUUID();
    const transcript = ["nmt-source-v1", nonce, id, path, state].join("\n");
    return {
      ...reply,
      status: 204,
      headers: {
        "nmt-challenge": id,
        "nmt-source-state": tamper ? "ready" : state,
        "nmt-peer": sign(
          null,
          Buffer.from(transcript),
          peer.privateKey,
        ).toString("base64url"),
      },
    };
  };
  const stage = () => contextPost({ selection: "private" }, signal);
  assert.equal(await checkSourceBroker(signal), false);
  await assert.rejects(stage(), /not ready/);
  tamper = true;
  await assert.rejects(stage(), /identity/);
  tamper = false;
  state = "ready";
  assert.equal(await checkSourceBroker(signal), true);
  const grant = await stage();
  assert.equal(grant.url, origin + path);
  assert.equal(grant.timeout, 80_000);
  assert.equal(grant.proxy, false);
  assert.equal(grant.maxRedirects, 0);
  assert.equal(
    grant.headers["CF-Access-Client-Secret"],
    connection.clientSecret,
  );
  const [id, signature] = grant.headers.Authorization.slice(4).split(".");
  const message = ["nmt-v1", id, "POST", path, grant.data].join("\n");
  assert.ok(
    verify(
      null,
      Buffer.from(message),
      client.publicKey,
      Buffer.from(signature!, "base64url"),
    ),
  );
  const count = requests;
  for (const invalid of [
    { ...connection, clientId: manager.cloudflare.clientId },
    { ...connection, publicKey: manager.publicKey },
    { ...connection, origin: manager.cloudflare.origin },
    { ...connection, clientSecret: "" },
  ]) {
    env.RELEASE_BROKER_CONNECTION = JSON.stringify(invalid);
    await assert.rejects(stage(), /broker connection/);
  }
  env.RELEASE_BROKER_CONNECTION = JSON.stringify(connection);
  env.RELEASE_BROKER_URL = "http://127.0.0.1:18083";
  await assert.rejects(stage(), /broker connection/);
  assert.equal(requests, count);
});

test("only the trusted publisher can bind a bounded image to this cleaned build", async (t) => {
  const node = testNode();
  const publisher = generateKeyPairSync("ed25519");
  const pin = publisher.publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-32)
    .toString("hex");
  const requestId = randomUUID();
  const command = {
    action: "heartbeat" as const,
    operationId: randomUUID(),
    nodeId: randomUUID(),
    operatorId: "operator",
    hostId: "1".repeat(64),
    bundleDigest: "3".repeat(64),
    ownerId: "user",
    projectId: 1,
    serviceId: randomUUID(),
    environmentId: randomUUID(),
    requestId,
    workload: "build" as const,
    executionId: randomUUID(),
    volumeId: randomUUID(),
    generation: 1,
    sequence: 2,
    leaseIssuedAt: 1,
    leaseExpiresAt: 300001,
    issuedAt: 1,
    expiresAt: 600001,
    cpuMillicores: 1000,
    memoryBytes: 2000000000,
    storageBytes: 2000000000,
    hostCpuMillicores: 1250,
    hostMemoryBytes: 3073741824,
    filesystemBytes: 67108864,
    maxPids: 128,
    maxOpenFiles: 1024,
    logRate: 100000,
    logBytes: 10000000,
    release: {
      id: requestId,
      repoId: 123,
      commit: "a".repeat(40),
      sourceDigest: "4".repeat(64),
      archiveLimit: 1000000000,
      unpackedLimit: 2000000000,
    },
  };
  const image = "sha256:" + "5".repeat(64);
  function published(bytes = 1000, unpacked = 2000) {
    const payload = JSON.stringify([
      "nmt-publication-v1",
      command.ownerId,
      1,
      command.environmentId,
      command.serviceId,
      requestId,
      123,
      command.release.commit,
      command.release.sourceDigest,
      command.executionId,
      1,
      image,
      bytes,
      unpacked,
    ]);
    return {
      image,
      bytes,
      unpacked,
      signature: sign(
        null,
        Buffer.from(payload),
        publisher.privateKey,
      ).toString("base64url"),
    };
  }
  const completed = {
    state: "stopped",
    cleaned: true,
    runningMs: 12501,
    publication: published(),
  };
  let reply = node.attest(command, completed);
  const server = createServer((req, res) => {
    if (node.challenge(req, res)) return;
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
    API_BASE_URL: "http://127.0.0.1:" + address.port + "/api/v1",
  });
  const read = (key = pin) =>
    Effect.runPromise(requestExecutionProof(command, node.publicKey, key));
  assert.deepEqual((await read())?.observation, completed);
  assert.equal(await read(node.publicKey), null);
  for (const runningMs of [undefined, -1, 1.2, 300001]) {
    reply = node.attest(command, { ...completed, runningMs });
    assert.equal(await read(), null);
  }
  const failed = { state: "failed", cleaned: true, runningMs: 8201 };
  reply = node.attest(command, failed);
  assert.deepEqual((await read())?.observation, failed);
  for (const publication of [
    published(1000000001),
    published(1000, 2000000001),
    { ...published(), image: "latest" },
    { ...published(), image: "sha256:" + "9".repeat(64) },
  ]) {
    reply = node.attest(command, { ...completed, publication });
    assert.equal(await read(), null);
  }
  const other = { ...command, executionId: randomUUID() };
  reply = node.attest(other, completed);
  assert.equal(
    await Effect.runPromise(requestExecutionProof(other, node.publicKey, pin)),
    null,
  );

  const runtime = {
    ...command,
    action: "renew" as const,
    workload: "backend" as const,
    requestId: randomUUID(),
    executionId: randomUUID(),
    operationId: randomUUID(),
    volumeId: randomUUID(),
    leaseIssuedAt: 30001,
    leaseExpiresAt: 330001,
    release: { ...command.release, image, port: 8080 },
  };
  const ready = {
    state: "running",
    runningMs: 25001,
    bootId: randomUUID(),
    credentialId: "9".repeat(64),
    stage: "ready",
    image,
  };
  const renew = () =>
    Effect.runPromise(requestExecutionProof(runtime, node.publicKey, pin));
  reply = node.attest(runtime, ready);
  assert.deepEqual((await renew())?.observation, ready);
  for (const runningMs of [undefined, -1, 0.1, 330001]) {
    reply = node.attest(runtime, { ...ready, runningMs });
    assert.equal(await renew(), null);
  }
  reply = node.attest(
    { ...runtime, release: { ...runtime.release, port: 3000 } },
    ready,
  );
  assert.equal(await renew(), null);

  // Database commands have no repository, HTTP port or release slot.
  const { release, ...base } = runtime;
  const postgres = {
    ...base,
    workload: "database" as const,
    cpuMillicores: 250,
    memoryBytes: 1_000_000_000,
    storageBytes: 1_000_000_000,
    postgres: {
      version: "18.6" as const,
      image,
      initialize: true,
      protectedBytes: 2_147_483_648,
    },
  };
  const readDatabase = () =>
    Effect.runPromise(requestExecutionProof(postgres, node.publicKey));
  reply = node.attest(postgres, ready);
  assert.equal(await readDatabase(), null);
  const database = {
    ...ready,
    postgresQuota: { projectBytes: 1_001_390_080, volumeBytes: 3_150_004_224 },
  };
  reply = node.attest(postgres, database);
  assert.deepEqual((await readDatabase())?.observation, database);
  // A retained source can have a different engine. Its signed evidence
  // must never be accepted for the catalog successor, even on replay.
  const source = {
    ...postgres,
    postgres: {
      ...postgres.postgres,
      version: "18.4",
      image: "sha256:" + "9".repeat(64),
      initialize: false,
    },
  };
  const sourceReady = { ...database, image: source.postgres.image };
  reply = node.attest(source, sourceReady);
  const readSource = () =>
    Effect.runPromise(requestExecutionProof(source, node.publicKey));
  assert.deepEqual((await readSource())?.observation, sourceReady);
  assert.equal(await readDatabase(), null);
  reply = node.attest(
    { ...source, postgres: { ...source.postgres, version: "18.6" } },
    sourceReady,
  );
  assert.equal(await readSource(), null);
  reply = node.attest(source, database);
  assert.equal(await readSource(), null);
  for (const postgresQuota of [
    { projectBytes: 999_972_864, volumeBytes: 3_150_004_224 },
    { projectBytes: 1_001_390_080, volumeBytes: 3_147_483_648 },
    // This leaves too little of the filesystem budget for execution scratch.
    { projectBytes: 1_001_390_080, volumeBytes: 3_200_000_000 },
    { projectBytes: 1_100_000_000, volumeBytes: 4_000_000_000 },
  ]) {
    reply = node.attest(postgres, { ...ready, postgresQuota });
    assert.equal(await readDatabase(), null);
  }
  reply = node.attest(postgres, {
    ...database,
    image: "sha256:" + "8".repeat(64),
  });
  assert.equal(await readDatabase(), null);
  reply = node.attest(postgres, {
    state: "stopped",
    cleaned: true,
    runningMs: 1,
  });
  assert.equal(await readDatabase(), null);
  const mixed = { ...postgres, release };
  reply = node.attest(mixed, ready);
  assert.equal(
    await Effect.runPromise(requestExecutionProof(mixed, node.publicKey)),
    null,
  );

  // The initial lease is the independent overlap cutoff. An old unscoped
  // start or a receipt from the other slot cannot extend that interval.
  const start = {
    ...runtime,
    release: { ...runtime.release, slot: "b" as const },
    sequence: 1,
    action: "start" as const,
    leaseIssuedAt: 1,
    leaseExpiresAt: 180001,
  };
  const check = (input: Parameters<typeof requestExecutionProof>[0]) =>
    Effect.runPromise(requestExecutionProof(input, node.publicKey, pin));
  reply = node.attest(start, ready);
  assert.deepEqual((await check(start))?.observation, ready);
  reply = node.attest(
    { ...start, release: { ...start.release, slot: "a" } },
    ready,
  );
  assert.equal(await check(start), null);
  for (const invalid of [
    { ...start, leaseExpiresAt: 180002 },
    { ...start, leaseExpiresAt: 300001 },
    { ...start, release: runtime.release, leaseExpiresAt: 300001 },
  ]) {
    reply = node.attest(invalid, ready);
    assert.equal(await check(invalid), null);
  }

  // A clean sandbox alone cannot prove the service data was detached
  // and retained. Rechecks need the same evidence as the original stop.
  const stop = {
    ...start,
    action: "stop" as const,
    sequence: 2,
    operationId: randomUUID(),
  };
  const absent = { state: "stopped", cleaned: true };
  reply = node.attest(stop, absent);
  assert.equal(await check(stop), null);
  reply = node.attest(stop, { ...absent, retainedVolumeId: randomUUID() });
  assert.equal(await check(stop), null);
  const retained = {
    ...absent,
    retainedVolumeId: stop.volumeId,
    runningMs: 42000,
  };
  reply = node.attest(stop, retained);
  assert.deepEqual((await check(stop))?.observation, retained);
  // A cleanup report for the old size cannot end the resized allocation.
  assert.equal(await check({ ...stop, memoryBytes: 512000000 }), null);
  assert.equal(await check({ ...stop, cpuMillicores: 500 }), null);
  for (const runningMs of [undefined, -1, 1.5, 180001]) {
    reply = node.attest(stop, { ...retained, runningMs });
    assert.equal(await check(stop), null);
  }
  reply = node.attest(stop, retained);
  assert.equal(await check({ ...stop, generation: 2 }), null);
  assert.equal(await check({ ...stop, executionId: randomUUID() }), null);
  assert.equal(await check({ ...stop, volumeId: randomUUID() }), null);
  const inspect = {
    ...stop,
    action: "inspect" as const,
    sequence: 3,
    operationId: randomUUID(),
  };
  assert.equal(await check(inspect), null);
  reply = node.attest(inspect, retained);
  assert.deepEqual((await check(inspect))?.observation, retained);
});

test("a source handoff uses separate broker authority and rejects a changed context", async (t) => {
  const management = generateKeyPairSync("ed25519");
  const publisher = generateKeyPairSync("ed25519");
  const pin = publisher.publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-32)
    .toString("hex");
  let stale = false;
  const server = createServer(async (req, res) => {
    if (fixtureChallenge(req, res)) return;
    const [challenge, proof] = req.headers.authorization!.slice(4).split(".");
    const body = await text(req);
    if (
      !verify(
        null,
        Buffer.from(
          "nmt-v1\n" + challenge + "\nPOST\n/releases/context\n" + body,
        ),
        management.publicKey,
        Buffer.from(proof!, "base64url"),
      )
    ) {
      res.writeHead(403).end();
      return;
    }
    const message =
      "nmt-build-context-v1\n" +
      (stale ? body.replace("a".repeat(40), "b".repeat(40)) : body);
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        signature: sign(
          null,
          Buffer.from(message),
          publisher.privateKey,
        ).toString("base64url"),
      }),
    );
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
    API_BASE_URL: "http://127.0.0.1:1",
    RELEASE_BROKER_URL: "http://127.0.0.1:" + address.port,
    RELEASE_BROKER_SIGNING_KEY: management.privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
  });
  const stage = () =>
    Effect.runPromise(
      prepareBuildContext(
        {
          ownerId: "owner",
          projectId: 1,
          environmentId: randomUUID(),
          serviceId: randomUUID(),
          installationId: 456,
          rootDirectory: ".",
          installCommand: "",
          buildCommand: "",
          startCommand: "",
          release: {
            id: randomUUID(),
            repoId: 123,
            commit: "a".repeat(40),
            sourceDigest: "d".repeat(64),
            archiveLimit: 1000000000,
            unpackedLimit: 2000000000,
          },
        },
        pin,
      ),
    );
  assert.equal(await stage(), true);
  stale = true;
  assert.equal(await stage(), false);
  stale = false;
  Object.assign(process.env, { RELEASE_BROKER_SIGNING_KEY: signingKey });
  assert.equal(await stage(), false);
  const reused = management.privateKey
    .export({ type: "pkcs8", format: "der" })
    .toString("base64");
  Object.assign(process.env, {
    NODE_SIGNING_KEY: reused,
    RELEASE_BROKER_SIGNING_KEY: reused + "\n",
  });
  assert.equal(await stage(), false);

  // A broker serving only the directory needs no legacy node route, but
  // it still cannot reuse any node's management key.
  const env = process.env;
  process.env = { ...env };
  t.after(() => {
    process.env = env;
  });
  Reflect.deleteProperty(process.env, "API_BASE_URL");
  Reflect.deleteProperty(process.env, "NODE_SIGNING_KEY");
  const route = {
    publicKey: testNode().publicKey,
    baseUrl: "http://127.0.0.1:1/api/v1",
    signingKey,
  };
  Object.assign(process.env, {
    WORKLOAD_NODE_CONNECTIONS: JSON.stringify([route]),
  });
  assert.equal(await stage(), true);
  Object.assign(process.env, {
    WORKLOAD_NODE_CONNECTIONS: JSON.stringify([
      { ...route, signingKey: reused },
    ]),
  });
  assert.equal(await stage(), false);
});
