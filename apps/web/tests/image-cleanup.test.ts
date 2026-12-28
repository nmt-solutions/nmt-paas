import assert from "node:assert/strict";
import { test } from "node:test";
import { verify } from "node:crypto";
import { gzipSync } from "node:zlib";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archive } from "../test/release-archive";
import { generateKeyPairSync, randomUUID, createHash, sign } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Redacted from "effect/Redacted";
import { testNode } from "../../../tests/preflight-fixture";
import { deliverRun, machine } from "./task-machine.fixture";
import { db, published, stageJobRelease } from "./task-submission-fixture";
import cleanup from "../src/config/image-cleanup.json";
import releases from "../src/config/releases.json";
import { buildGrant, publicationMessage } from "@repo/api-sdk/node-execution";

cleanup.enabled = true;
const publisher = generateKeyPairSync("ed25519");
releases.publisherPublicKey = publisher.publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-32)
  .toString("hex");
const { RegistryCleaner } = await import("../src/services/registry-cleaner");
const { database } = await import("@repo/database");
const { checkTaskStorage } = await import("../src/services/task-submission");
const { imageCleanup, removeImage } =
  await import("../src/services/image-cleanup");
const { submitTask } = await import("../src/services/task-submission");
const digest = (digit: string) => "sha256:" + digit.repeat(64);

async function fixture() {
  const job = await published();
  const { ownerId, target, releaseId } = job;
  const node = testNode();
  const operator = randomUUID();
  const nodeId = randomUUID();
  const hostId = createHash("sha256").update(nodeId).digest("hex");
  const bundleDigest = "2".repeat(64);
  await db.query(
    `insert into "WorkloadNodes" (id,"hostId","ownerId",name,"publicKey","bundleDigest","enrolledAt")
 values($1,$2,$3,'Test',$4,$5,now())`,
    [nodeId, hostId, operator, node.publicKey, bundleDigest],
  );
  async function attest(requestId: string, image: string) {
    const { hardware, release } = (
      await db.query(
        'select hardware,release from "ResourceStarts" where "requestId"=$1',
        [requestId],
      )
    ).rows[0];
    const allocation = (
      await db.query(
        `select '{"cpuMillicores":1500,"memoryBytes":2000000000,"filesystemBytes":4096}'::jsonb as allocation`,
      )
    ).rows[0].allocation;
    const now = Date.now();
    const command = {
      ...target,
      ownerId,
      requestId,
      operatorId: operator,
      nodeId,
      hostId,
      bundleDigest,
      action: "inspect" as const,
      workload: "build" as const,
      release: {
        id: requestId,
        repoId: 4567,
        commit: release.commit,
        sourceDigest: release.sourceDigest,
        archiveLimit: 1000000000,
        unpackedLimit: 2000000000,
      },
      operationId: randomUUID(),
      volumeId: randomUUID(),
      executionId: randomUUID(),
      generation: 1,
      sequence: 2,
      issuedAt: now,
      expiresAt: now + 600000,
      leaseIssuedAt: now,
      leaseExpiresAt: now + 300000,
      cpuMillicores: 500,
      memoryBytes: 256000000,
      storageBytes: 256000000,
      hostCpuMillicores: 1500,
      hostMemoryBytes: 2000000000,
      filesystemBytes: 4096,
      maxPids: 128,
      maxOpenFiles: 1024,
      logRate: 100000,
      logBytes: 10000000,
    };
    const content = { image, bytes: 256, unpacked: 512 };
    const signature = sign(
      null,
      Buffer.from(publicationMessage(command, content)),
      publisher.privateKey,
    ).toString("base64url");
    const publication = { ...content, signature };
    const observation = {
      state: "stopped",
      cleaned: true,
      runningMs: 10,
      publication,
    };
    const identity = [
      ownerId,
      target.projectId,
      target.environmentId,
      target.serviceId,
      requestId,
      "build",
      nodeId,
      "Free",
      hardware,
      allocation,
      command.release,
      command.executionId,
      1,
      command.volumeId,
      now,
      now + 600000,
    ];
    const execution = {
      ...command,
      ...observation,
      confirmedAt: now,
      pending: false,
      issuedIdentity: createHash("sha256")
        .update(JSON.stringify(identity))
        .digest("hex"),
      cleanupReceipt: node.attest(command, observation),
    };
    const proof = {
      ...release.provenance,
      archive: digest("c"),
      receipt: publication,
    };
    await db.query(
      `update "ResourceStarts" set "nodeId"=$2,allocation=$3,release=$4,execution=$5 where "requestId"=$1`,
      [
        requestId,
        nodeId,
        allocation,
        { ...release, ...command.release, provenance: proof },
        execution,
      ],
    );
    return command;
  }
  const originalCommand = await attest(releaseId, digest("b"));
  async function build(image: string) {
    const next = await stageJobRelease(job);
    await attest(next.requestId, image);
    return next;
  }
  const plan = () => Effect.runPromise(imageCleanup(operator));
  return {
    operator,
    job,
    build,
    plan,
    originalCommand,
    publicKey: node.publicKey,
  };
}

test("only the enrolled pending guest receives the Job binding once and buffers are erased", async (t) => {
  const { job, build } = await fixture();
  const node = await machine(t);
  const { SecretChecks, SecretRoot, manageSecret, withGuestInputs } =
    await import("../src/services/scoped-secrets");
  const { SecretCustody } = await import("../src/services/secret-custody");
  const roots = {
    legacy: Redacted.make("1".repeat(64)),
    service: Redacted.make("2".repeat(64)),
  };
  for (const name of ["ONLY_JOB", "UNBOUND"]) {
    await Effect.runPromise(
      manageSecret(job.target, job.ownerId, {
        action: "create",
        environmentId: job.target.environmentId,
        name,
        value: Redacted.make("synthetic-" + name),
        consumer: name === "ONLY_JOB" ? "job" : undefined,
      }).pipe(
        Effect.provideService(SecretRoot, roots),
        Effect.provide(SecretCustody.layer),
        Effect.provide(SecretChecks.layer),
      ),
    );
  }
  const current = await build(digest("c"));
  await current.publish();
  let calls = 0;
  node.beforeStartReply = async () => {
    const [guest] = node.vms.values();
    const { bootId, credentialId, ...command } = guest!;
    assert.ok(bootId && credentialId);
    let retained: Buffer | undefined;
    const deliver = (key: string, generation = command.generation) =>
      Effect.runPromise(
        withGuestInputs({ ...command, generation }, key, async (inputs) => {
          calls++;
          assert.deepEqual([...inputs.keys()], ["ONLY_JOB"]);
          retained = inputs.get("ONLY_JOB");
          assert.equal(retained?.toString(), "synthetic-ONLY_JOB");
          const events = await db.query(
            'select * from "SecretAccessEvents" where "serviceId"=$1 and action=$2',
            [job.target.serviceId, "job"],
          );
          assert.equal(events.rowCount, 1);
          assert.doesNotMatch(
            JSON.stringify(events.rows),
            /synthetic|ONLY_JOB/,
          );
        }).pipe(
          Effect.provideService(SecretRoot, roots),
          Effect.provide(SecretCustody.layer),
        ),
      );
    await assert.rejects(deliver("0".repeat(64)));
    await assert.rejects(deliver(node.publicKey, command.generation + 1));
    await deliver(node.publicKey);
    assert.ok(retained && retained.every((byte) => byte === 0));
    await assert.rejects(deliver(node.publicKey));
  };
  const run = await Effect.runPromise(submitTask(job.ownerId, job.input));
  await deliverRun(run.id);
  assert.equal(calls, 1);
});

test("a drain during handoff denies a second image read and withholds the task input", async (t) => {
  const { job, build } = await fixture();
  const node = await machine(t);
  const { manageNode } = await import("../src/services/node-enrollment");
  const { imageBroker } =
    await import("../src/services/publication/image-broker");
  const current = await build(digest("b"));
  await current.publish();
  const reads: string[] = [];
  const pull = imageBroker({
    async pullBearer() {
      return "fixture";
    },
    async request(input) {
      reads.push(new URL(String(input)).pathname);
      return new Response(null, { status: 404 });
    },
  });
  node.beforeStartReply = async () => {
    const [guest] = node.vms.values();
    const { bootId, credentialId, ...command } = guest!;
    assert.ok(bootId && credentialId);
    await Effect.runPromise(
      Effect.gen(function* () {
        const clock = yield* Clock.Clock;
        yield* pull(command, node.publicKey).pipe(
          Effect.provideService(Clock.Clock, {
            currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
            currentTimeNanos: clock.currentTimeNanos,
            monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
            monotonicTimeNanos: clock.monotonicTimeNanos,
            sleep: (duration) => clock.sleep(duration),
            currentTimeMillisUnsafe: () => command.leaseExpiresAt,
            currentTimeMillis: Effect.succeed(command.leaseExpiresAt),
          }),
        );
      }),
    );
    assert.equal(reads.length, 0);
    await Effect.runPromise(pull(command, node.publicKey));
    await Effect.runPromise(
      manageNode(command.operatorId, {
        id: command.nodeId,
        revision: 1,
        action: "drain",
      }),
    );
    await Effect.runPromise(pull(command, node.publicKey));
  };
  const run = await Effect.runPromise(submitTask(job.ownerId, job.input));
  await deliverRun(run.id);
  assert.equal(node.vms.size, 1);
  assert.equal(node.tickets.length, 0);
  assert.equal(reads.length, 1);
  assert.ok(reads[0]?.endsWith("/manifests/" + digest("b")));
});

test("the current job release and a compatibility-held queued run keep their separate images", async () => {
  const { job, plan, build } = await fixture();
  assert.equal((await plan())[0]?.reason, "Current job release");
  await Effect.runPromise(submitTask(job.ownerId, job.input));
  const next = await build(digest("a"));
  await next.publish();
  const images = await plan();
  assert.equal(
    images.find((item) => item.image === digest("b"))?.reason,
    "Pinned task run",
  );
  assert.equal(
    images.find((item) => item.image === digest("a"))?.reason,
    "Current job release",
  );
});

test("the shared allowance keeps duplicate publications charged once through uncertain removal and charges a later reuse", async () => {
  const { operator, plan, job, build } = await fixture();
  await build(digest("a"));
  await build(digest("a"));
  const usage = (bytes: number) =>
    database.transaction((tx) => checkTaskStorage(tx, job.ownerId, 0, bytes));
  await usage(512);
  await assert.rejects(usage(511), { reason: "objects" });
  const images = await plan();
  assert.equal(images.length, 2);
  const initial = images.find((item) => item.image === digest("a"))?.selection;
  assert.ok(initial);
  let present = true;
  let verified = false;
  const remove = (selection: typeof initial) =>
    Effect.runPromise(
      removeImage(operator, selection!).pipe(
        Effect.provideService(RegistryCleaner, {
          async locate() {
            return 507;
          },
          async remove(_target, id, _signal, checkOnly) {
            if (id !== 507) throw new Error();
            if (!checkOnly) present = false;
            return !present && verified ? "removed" : "uncertain";
          },
        }),
      ),
    );
  await remove(initial);
  await assert.rejects(usage(511), { reason: "objects" });
  const check = (await plan()).find(
    (item) => item.image === digest("a"),
  )?.selection;
  assert.ok(check);
  verified = true;
  await remove(check);
  await usage(256);
  await build(digest("a"));
  await assert.rejects(usage(511), { reason: "objects" });
  await assert.rejects(remove(initial));
});

test("publication wins a stale preview, while an unresolved cleanup prevents a late release from becoming current", async () => {
  const { operator, plan, job, build } = await fixture();
  const first = await build(digest("a"));
  const selection = async (image: string) => {
    const target = (await plan()).find(
      (item) => item.image === image,
    )?.selection;
    assert.ok(target);
    return target;
  };
  let deletions = 0;
  const cleaner = {
    async locate() {
      return 33;
    },
    async remove() {
      deletions++;
      return "uncertain" as const;
    },
  };
  const remove = (
    input: Awaited<ReturnType<typeof selection>>,
    as = operator,
  ) =>
    Effect.runPromise(
      removeImage(as, input).pipe(
        Effect.provideService(RegistryCleaner, cleaner),
      ),
    );
  const stale = await selection(digest("a"));
  await assert.rejects(remove(stale, randomUUID()));
  await first.publish();
  await assert.rejects(remove(stale));
  assert.equal(deletions, 0);
  const late = await build(digest("c"));
  const current = await selection(digest("c"));
  await Promise.allSettled([remove(current), remove(current)]);
  assert.equal(deletions, 1);
  await late.publish();
  const receipt = await Effect.runPromise(submitTask(job.ownerId, job.input));
  assert.equal(receipt.version, 2);
});

test("a racing manifest upload blocks a stale selection and uncertain content still consumes the shared allowance", async () => {
  const { job, plan, build, operator } = await fixture();
  await build(digest("a"));
  const review = (await plan()).find(
    (item) => item.image === digest("a"),
  )?.selection;
  assert.ok(review);
  const { ownerId } = job;
  const upload = await stageJobRelease(job);
  await db.query(
    `update "ResourceStarts" set release=jsonb_set(release,'{provenance}',$2),execution=null
   where "requestId"=$1`,
    [
      upload.requestId,
      { outcome: "publishing", upload: { image: digest("a"), bytes: 384 } },
    ],
  );
  const cleaner = {
    async locate() {
      return 11;
    },
    async remove() {
      return "removed" as const;
    },
  };
  await assert.rejects(
    Effect.runPromise(
      removeImage(operator, review).pipe(
        Effect.provideService(RegistryCleaner, cleaner),
      ),
    ),
  );
  await db.query(
    `update "ResourceStarts" set release=jsonb_set(release,'{provenance,outcome}','"unconfirmed"') where "requestId"=$1`,
    [upload.requestId],
  );
  assert.equal(
    (await plan()).find((item) => item.image === digest("a"))?.selection,
    null,
  );
  await assert.rejects(
    database.transaction((tx) => checkTaskStorage(tx, ownerId, 0, 639)),
    { reason: "objects" },
  );
  await database.transaction((tx) => checkTaskStorage(tx, ownerId, 0, 640));
});

test("an unrelated environment cannot displace the currently selectable job release", async () => {
  const { operator, plan, job, build } = await fixture();
  const next = await build(digest("a"));
  await next.publish();
  await db.query(
    'update "ResourceStarts" set "environmentId"=gen_random_uuid() where "requestId"=$1',
    [next.requestId],
  );
  assert.deepEqual(await Effect.runPromise(imageCleanup(randomUUID())), []);
  const visible = await plan();
  assert.equal(visible.length, 1);
  assert.equal(visible[0]?.reason, "Current job release");
  assert.equal(visible[0]?.selection, null);
  await db.query('update "Projects" set "userId"=$1 where id=$2', [
    operator,
    job.target.projectId,
  ]);
  assert.deepEqual(await plan(), []);
});

test("a rollback record keeps every publication of its original digest even after standby stops", async () => {
  const { job, build, plan } = await fixture();
  const first = await build(digest("a"));
  await build(digest("a"));
  await db.query(`update "ProjectServices" set kind='frontend' where id=$1`, [
    job.target.serviceId,
  ]);
  await db.query(
    `INSERT INTO "ResourceStarts"
   ("ownerId","projectId","environmentId","serviceId","requestId",workload,hardware,state,deadline,plan,release)
   SELECT "ownerId","projectId","environmentId","serviceId",gen_random_uuid(),'frontend',hardware,'released',now(),plan,
     jsonb_build_object('id',gen_random_uuid(),'replaces',$2::uuid,'image',$3::text)
   FROM "ResourceStarts" WHERE "requestId"=$1`,
    [job.releaseId, first.requestId, digest("d")],
  );
  const kept = (await plan()).find((item) => item.image === digest("a"));
  assert.equal(kept?.reason, "Rollback version");
  assert.equal(kept?.selection, null);
});

test("a partial publication record cannot hide another copy of the same digest", async () => {
  const { job, plan, build } = await fixture();
  const image = digest("a");
  await build(image);
  const duplicate = await build(image);
  await db.query(
    `update "ResourceStarts" set release=release #- '{provenance,receipt}'
 where "ownerId"=$1 and "requestId"=$2`,
    [job.ownerId, duplicate.requestId],
  );
  assert.equal(
    (await plan()).find((item) => item.image === image)?.selection,
    null,
  );
  // The independently signed execution survives a missing metadata block.
  await db.query(
    `update "ResourceStarts" set release=release - 'provenance'
    where "ownerId"=$1 and "requestId"=$2`,
    [job.ownerId, duplicate.requestId],
  );
  assert.equal(
    (await plan()).find((item) => item.image === image)?.selection,
    null,
  );
});

test("a partial restore cannot mint a new task pin to a version already removed", async () => {
  const { operator, plan, job, build } = await fixture();
  const newer = await build(digest("a"));
  await newer.publish();
  const old = (await plan()).find(
    (item) => item.image === digest("b"),
  )?.selection;
  assert.ok(old);
  await Effect.runPromise(
    removeImage(operator, old).pipe(
      Effect.provideService(RegistryCleaner, {
        async locate() {
          return 292;
        },
        async remove() {
          return "removed";
        },
      }),
    ),
  );
  await db.query(
    'update "ResourceStarts" set "environmentId"=gen_random_uuid() where "requestId"=$1',
    [newer.requestId],
  );
  await assert.rejects(Effect.runPromise(submitTask(job.ownerId, job.input)));
});

test("an upload that contradicts its signed publication cannot authorize cleanup", async () => {
  const { plan, build } = await fixture();
  const created = await build(digest("a"));
  await db.query(
    `update "ResourceStarts" set release=jsonb_set(release,'{provenance,upload}',$2)
  where "requestId"=$1`,
    [created.requestId, { image: digest("d"), bytes: 256 }],
  );
  const item = (await plan()).find((row) => row.image === digest("a"));
  assert.equal(item?.selection, null);
  assert.equal(item?.reason, "Unverified publication");
});

test("losing ownership during package resolution cancels the removal", async () => {
  const { operator, plan, job, build } = await fixture();
  await build(digest("a"));
  const selection = (await plan()).find(
    (item) => item.image === digest("a"),
  )?.selection;
  assert.ok(selection);
  let deleted = false;
  await assert.rejects(
    Effect.runPromise(
      removeImage(operator, selection).pipe(
        Effect.provideService(RegistryCleaner, {
          async locate() {
            await db.query('update "Projects" set "userId"=$1 where id=$2', [
              randomUUID(),
              job.target.projectId,
            ]);
            return 14;
          },
          async remove() {
            deleted = true;
            return "removed";
          },
        }),
      ),
    ),
  );
  assert.equal(deleted, false);
  assert.deepEqual(await plan(), []);
});

test("a signed execution still counts toward storage if its provenance is missing", async () => {
  const { job } = await fixture();
  await db.query(
    `update "ResourceStarts" set release=release - 'provenance'
    where "ownerId"=$1 and "requestId"=$2`,
    [job.ownerId, job.releaseId],
  );
  await assert.rejects(
    database.transaction((tx) => checkTaskStorage(tx, job.ownerId, 0, 255)),
    { reason: "objects" },
  );
});

test("the private listener stages only the signed selection, consumes the challenge and closes the stage", async (t) => {
  const { job, publicKey, originalCommand } = await fixture();
  const { executionIdentity } =
    await import("../src/services/execution-identity");
  const {
    rows: [original],
  } = await db.query('select * from "ResourceStarts" where "requestId"=$1', [
    job.releaseId,
  ]);
  const { planTerms } = await import("../src/services/plan-terms");
  const { startReleaseBroker } =
    await import("../src/services/publication/private-broker");
  const client = generateKeyPairSync("ed25519");
  const source = generateKeyPairSync("ed25519");
  const previous = releases.sourcePublicKey;
  releases.sourcePublicKey = source.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
  const directory = await mkdtemp(join(tmpdir(), "nmt-private-"));
  t.after(async () => {
    releases.sourcePublicKey = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const commands = {
    nodeVersion: "26.15.1",
    installCommand: "npm ci",
    buildCommand: "npm run build",
    startCommand: "npm start",
  };
  const {
    rows: [service],
  } = await db.query(
    'update "ProjectServices" set source=source || $1 where id=$2 returning source',
    [commands, job.target.serviceId],
  );
  const terms = planTerms("Free");
  const release = {
    id: job.releaseId,
    repoId: service.source.repoId,
    commit: service.source.commit,
    sourceDigest: createHash("sha256")
      .update(JSON.stringify([service.source, null]))
      .digest("hex"),
    archiveLimit: terms.maxOciArchiveBytes,
    unpackedLimit: terms.maxUnpackedImageBytes,
  };
  await db.query(
    `update "ResourceStarts" set "nodeRevision"=0,execution=null, state='reserved', deadline=now()+interval '5 min', release=$1 where "requestId"=$2`,
    [
      {
        ...release,
        installationId: 456,
        buildOnly: true,
        buildInputs: [],
        provenance: { outcome: "selected" },
      },
      job.releaseId,
    ],
  );
  const deny = async () => {
    throw new Error("Unexpected adapter");
  };
  const broker = await startReleaseBroker({
    verificationKey: client.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    directory,
    sourceKey: source.privateKey,
    publisherKey: publisher.privateKey,
    baseImage: "node@sha256:" + "1".repeat(64),
    jobBaseImage: "node@sha256:" + "2".repeat(64),
    githubAppJwt: async () => "fixture",
    registryBearer: deny,
    pullBearer: deny,
    async request(input) {
      const url = new URL(String(input));
      if (url.pathname === "/app/installations/456/access_tokens")
        return Response.json(
          {
            token: "fixture",
            permissions: { contents: "read" },
            repositories: [{ id: 4567, full_name: "studio/storefront" }],
          },
          { status: 201 },
        );
      if (url.pathname === "/repos/studio/storefront/tarball/" + release.commit)
        return Response.redirect(
          "https://codeload.github.com/studio/storefront/legacy.tar.gz/" +
            release.commit,
        );
      if (url.hostname !== "codeload.github.com") return deny();
      const bytes = await archive([
        { name: "repo/index", content: "selected" },
      ]);
      return new Response(new Uint8Array(gzipSync(bytes)));
    },
    async runScanner() {
      return JSON.stringify({
        SchemaVersion: 2,
        Results: [
          { Target: "fixture", Packages: [{ Name: "sample", Version: "1" }] },
        ],
      });
    },
  });
  t.after(() => broker.close());
  const url = broker.origin + "/releases/context";
  const request = {
    ownerId: job.ownerId,
    ...job.target,
    release,
    installationId: 456,
    rootDirectory: ".",
    ...commands,
    challenge: randomUUID(),
  };
  const body = JSON.stringify(request);
  const challenge = await fetch(url, { method: "HEAD" });
  const id = challenge.headers.get("NMT-Challenge");
  const signature = sign(
    null,
    Buffer.from(["nmt-v1", id, "POST", "/releases/context", body].join("\n")),
    client.privateKey,
  );
  const post = (content: string) =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization: "NMT " + id + "." + signature.toString("base64url"),
        "content-type": "application/json",
      },
      body: content,
    });
  assert.equal((await post(body.replace("npm ci", "wrong"))).status, 401);
  const response = await post(body);
  assert.equal(response.status, 200);
  const proof = await response.json();
  assert.ok(
    verify(
      null,
      Buffer.from("nmt-build-context-v1\n" + body),
      source.publicKey,
      Buffer.from(proof.signature, "base64url"),
    ),
  );
  assert.equal((await post(body)).status, 401);
  assert.equal((await readdir(directory)).length, 1);
  // Simulate the independently issued start in the disposable control DB.
  // No uploaded code runs. The sole solve fails before an export is returned.
  const saved = original.execution;
  const command = {
    ...originalCommand,
    action: "start" as const,
    sequence: 1,
    release,
  };
  const run = {
    ...command,
    issuedNodeId: command.nodeId,
    buildGrant: buildGrant(command),
    pending: true,
    state: "unknown",
    issuedIdentity: executionIdentity({ ...original, release }, saved),
  };
  await db.query(
    `update "ResourceStarts" set state='recovery',execution=$2 where "requestId"=$1`,
    [job.releaseId, run],
  );
  const seen: string[] = [];
  const peer = {
    publicKey,
    signal: new AbortController().signal,
    async solve({ context }: { context: string }) {
      seen.push(await readFile(join(context, "source", "index"), "utf8"));
      throw new Error("No isolated builder in this test");
    },
  };
  await assert.rejects(
    broker.prepare(command, { ...peer, publicKey: "0".repeat(64) }),
  );
  assert.deepEqual(seen, []);
  await assert.rejects(broker.prepare(command, peer));
  await assert.rejects(broker.prepare(command, peer));
  assert.deepEqual(seen, ["selected"]);
  const {
    rows: [record],
  } = await db.query(
    'select release from "ResourceStarts" where "requestId"=$1',
    [job.releaseId],
  );
  assert.deepEqual(record.release.provenance.node, {
    version: commands.nodeVersion,
    digest: "2".repeat(64),
  });
  await broker.close();
  assert.deepEqual(await readdir(directory), []);
});
