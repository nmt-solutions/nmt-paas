import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { launch } from "./sandbox.mjs";

function listener(connect) {
  const server = createServer({ pauseOnConnect: true }, connect);
  server.maxConnections = 64;
  return server;
}

export function forward(incoming, target) {
  const upstream = target?.idle.values().next().value;
  incoming.on("error", () => incoming.destroy());
  if (!upstream) return incoming.destroy();
  target.idle.delete(upstream);
  incoming.on("close", () => upstream.destroy());
  upstream.on("close", () => incoming.destroy());
  incoming.setTimeout(30000, () => incoming.destroy());
  incoming.pipe(upstream).pipe(incoming);
}

export async function bind(port, current) {
  const server = listener((stream) => forward(stream, current()));
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return server;
}

async function healthy(port) {
  try {
    const response = await fetch("http://127.0.0.1:" + port + "/", {
      redirect: "manual",
      headers: { Connection: "close" },
      signal: AbortSignal.timeout(1800),
    });
    await response.body?.cancel();
    return response.status >= 200 && response.status < 400;
  } catch {
    return false;
  }
}

export async function candidate(artifact) {
  const gateway =
    "/run/user/" +
    process.getuid() +
    "/nmt-preview-apps/" +
    randomUUID() +
    ".sock";
  const idle = new Set();
  const inlet = listener((stream) => {
    stream.on("error", () => stream.destroy());
    stream.once("close", () => idle.delete(stream));
    idle.add(stream);
  });
  let job;
  let probe;
  let exited = false;
  async function stop() {
    inlet.close();
    for (const socket of idle) socket.destroy();
    await job?.stop();
  }
  try {
    inlet.listen(gateway);
    await once(inlet, "listening");
    job = await launch(artifact, gateway);
    job.finished.then(() => {
      exited = true;
    });
    const target = { idle, stop, finished: job.finished };
    probe = await bind(0, () => target);
    const port = probe.address().port;
    const deadline = Date.now() + 30000;
    while (!exited && Date.now() < deadline) {
      await wait(300);
      if (idle.size && (await healthy(port))) return target;
    }
    throw Error("Startup check failed");
  } catch (error) {
    await stop();
    throw error;
  } finally {
    probe?.close();
  }
}
