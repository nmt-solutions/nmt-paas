import {
  readFileSync,
  existsSync,
  renameSync,
  writeFileSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { sign } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { compile, state } from "./sandbox.mjs";
import { bind, candidate } from "./runtime.mjs";

process.umask(0o077);
const json = (file) => JSON.parse(readFileSync(join(state, file), "utf8"));
const live = new Map();
const records = existsSync(join(state, "releases.json"))
  ? json("releases.json")
  : {};
const requestPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const secret = join(state, "../keys/private-app-access");

function save() {
  const file = join(state, "releases.json");
  writeFileSync(file + ".part", JSON.stringify(records) + "\n");
  renameSync(file + ".part", file);
}

// Builds run sequentially. Only prune content-addressed files in our
// artifact directory after the new active set is durable.
function pruneArtifacts() {
  const keep = new Set(
    Object.values(records).map((record) => record.running?.artifact),
  );
  const directory = join(state, "artifacts");
  for (const file of readdirSync(directory)) {
    if (/^[a-f0-9]{64}\.tar$/.test(file) && !keep.has(file.slice(0, 64))) {
      unlinkSync(join(directory, file));
    }
  }
}

async function promote(name, port, artifact) {
  const target = await candidate(artifact);
  const previous = live.get(name);
  try {
    const server =
      previous?.server ?? (await bind(port, () => live.get(name)?.target));
    live.set(name, { server, target });
    target.finished.then(() => {
      if (live.get(name)?.target !== target) return;
      server.close();
      live.delete(name);
      records[name].phase = "failed";
      save();
      void target.stop();
    });
  } catch (error) {
    await target.stop();
    throw error;
  }
  await previous?.target.stop();
}

async function update(name, app, request) {
  const record = records[name];
  if (
    !request ||
    request.source !== app.digest ||
    !requestPattern.test(request.id) ||
    request.id === record.requestId ||
    !["deploy", "stop"].includes(request.action)
  )
    return;
  record.requestId = request.id;
  record.phase = "building";
  save();
  try {
    await exchange(name, app).catch(() => null);
    if (request.action === "stop") {
      const previous = live.get(name);
      live.delete(name);
      previous?.server.close();
      await previous?.target.stop();
      record.running = null;
      record.phase = "stopped";
    } else {
      const artifact = await compile(app.digest);
      record.phase = "starting";
      await exchange(name, app).catch(() => null);
      if (json("apps.json")[name]?.digest !== app.digest)
        throw Error("Approval changed");
      await promote(name, app.port, artifact);
      record.running = { artifact, source: app.digest };
      record.phase = "live";
    }
  } catch {
    record.phase = "failed";
  }
  save();
  pruneArtifacts();
  console.log(name, record.phase);
}

async function exchange(name, app) {
  const { origin, sync } = json("connection.json");
  if (sync !== "automatic") return null;
  if (
    !/^https:\/\/nmt-paas(-web)?-[a-z0-9]+-nmt-solutions\.vercel\.app$/.test(
      origin,
    )
  )
    throw Error("Unexpected destination");
  const record = records[name];
  const body = JSON.stringify({
    name,
    source: app.digest,
    port: app.port,
    phase: record.phase,
    requestId: record.requestId,
    active: live.has(name) ? (record.running?.source ?? null) : null,
    stamp: Date.now(),
  });
  const message = Buffer.from(origin + "/api/private-apps\n" + body);
  const signature = sign(
    null,
    message,
    readFileSync(join(state, "../keys/private-app-host.pem")),
  );
  const response = await fetch(origin + "/api/private-apps", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    body,
    headers: {
      "content-type": "application/json",
      origin,
      "x-nmt-host": signature.toString("base64url"),
      "x-vercel-protection-bypass": readFileSync(secret, "utf8").trim(),
    },
  });
  if (!response.ok) throw Error("Console rejected request");
  return (await response.json()).request;
}

const initial = json("apps.json");
for (const [name, app] of Object.entries(initial)) {
  const record = (records[name] ??= {
    phase: "stopped",
    requestId: null,
    running: null,
  });
  if (record.phase === "building" || record.phase === "starting")
    record.phase = "failed";
  if (record.running) {
    try {
      await promote(name, app.port, record.running.artifact);
      console.log(name, "restored");
    } catch {
      record.phase = "failed";
    }
  }
}
save();

async function sync() {
  for (const [name, app] of Object.entries(json("apps.json"))) {
    const record = (records[name] ??= {
      phase: "stopped",
      requestId: null,
      running: null,
    });
    try {
      const request = await exchange(name, app);
      if (request && request.id !== record.requestId) {
        await update(name, app, request);
        await exchange(name, app);
      }
    } catch {
      console.warn(name, "console unavailable");
    }
  }
}

for (;;) {
  // An operator on this host can also deploy a reviewed revision offline.
  const path = join(state, "local-request.json");
  if (existsSync(path)) {
    const { name, action, source, id } = json("local-request.json");
    renameSync(path, path + ".received");
    const apps = json("apps.json");
    if (Object.hasOwn(apps, name))
      await update(name, apps[name], { id, action, source });
  }
  await sync();
  await wait(15000);
}
