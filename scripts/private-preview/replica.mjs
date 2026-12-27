import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { sign } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  root,
  catalog,
  lookup,
  startConsumer,
  unsentResults,
  acknowledge,
  prepareSource,
} from "./engine.mjs";
import { startApi } from "./dispatch.mjs";

const { origin } = JSON.parse(
  readFileSync(join(root, "replica/connection.json"), "utf8"),
);
if (
  !/^https:\/\/nmt-paas(-web)?-[a-z0-9]+-nmt-solutions\.vercel\.app$/.test(
    origin,
  )
) {
  throw Error("Unexpected preview origin");
}
const endpoint = origin + "/api/private-apps";
const key = readFileSync(join(root, "keys/private-app-host.pem"));
const access = readFileSync(
  join(root, "keys/private-app-access"),
  "utf8",
).trim();
let stamp = 0;

async function send(data) {
  stamp = Math.max(Date.now(), stamp + 1);
  const body = JSON.stringify({ ...data, stamp });
  const signature = sign(null, Buffer.from(endpoint + "\n" + body), key);
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(data.action === "watch" ? 265000 : 12000),
    body,
    headers: {
      origin,
      "content-type": "application/json",
      "x-nmt-host": signature.toString("base64url"),
      "x-vercel-protection-bypass": access,
    },
  });
  if (response.status === 409 && data.result) return;
  if (!response.ok) throw Error("Preview HTTP " + response.status);
  if (data.action === "watch") return response.json();
}

// Sequence signed reports so delayed requests cannot overtake newer stages.
// A lost response never turns a successful container start into a failed build.
let sending = Promise.resolve();
function notify(name, result) {
  const delivery = sending.then(async () => {
    const { digest, port } = catalog()[name];
    await send({ name, source: digest, port, result });
  });
  sending = delivery.catch(() => {});
  return delivery;
}

async function report(row, phase) {
  try {
    await notify(row.app, { id: row.id, requestId: row.request_id, phase });
    if (row.pending_result === phase) await acknowledge(row);
    console.log("Deployment", row.id, phase);
  } catch {
    console.warn("Could not deliver phase", row.id, phase);
  }
}

const api = await startApi();
const worker = startConsumer(report);
await worker.waitUntilReady();
async function dispatch(job) {
  const app = catalog()[job.name];
  if (
    !app ||
    !Number.isSafeInteger(job.id) ||
    job.id < 1 ||
    !["deploy", "stop"].includes(job.action)
  )
    throw Error("Unexpected request");
  try {
    prepareSource(job.name, job.source);
  } catch {
    await notify(job.name, {
      id: job.id,
      requestId: job.requestId,
      phase: "failed",
    });
    return;
  }
  await api.submit(job);
  const saved = await lookup(job.id, job.userId);
  await report(saved, saved.pending_result ?? "queued");
}

let backoff = 2000;
let ready = false;
for (;;) {
  try {
    for (const name of Object.keys(catalog())) await notify(name, null);
    for (const row of await unsentResults())
      await report(row, row.pending_result);
    if (!ready) {
      execFileSync("systemd-notify", ["--ready"]);
      ready = true;
    }
    console.log("Waiting for deployment events");
    const jobs = await send({ action: "watch" });
    for (const job of jobs) await dispatch(job);
    backoff = 2000;
  } catch (error) {
    const reason = /^Preview HTTP \d{3}$/.test(error.message)
      ? error.message
      : error.name;
    console.warn("Reconnecting", reason);
    await wait(backoff);
    backoff = Math.min(60000, backoff * 2);
  }
}
