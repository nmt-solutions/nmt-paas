import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { Queue } from "bullmq";

export async function taskRedis() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No loopback port");
  const connection = {
    host: "127.0.0.1",
    port: address.port,
    password: randomBytes(32).toString("hex"),
  };
  server.close();
  await once(server, "close");
  // Read the disposable password from stdin so it never appears in process listings.
  const redis = spawn("redis-server", ["-"], {
    windowsHide: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  await once(redis, "spawn");
  const exited = once(redis, "exit");
  redis.stdin.end(
    [
      "bind " + connection.host,
      "port " + connection.port,
      "requirepass " + connection.password,
      'save ""',
      "appendonly no",
      "",
    ].join("\n"),
  );
  const queue = new Queue("task-runs", { connection });
  queue.on("error", () => {});
  async function close() {
    await queue.close();
    redis.kill();
    await exited;
  }
  try {
    await Promise.race([
      queue.waitUntilReady(),
      exited.then(() => {
        throw new Error("Redis exited");
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Redis unavailable")), 10000).unref(),
      ),
    ]);
  } catch (error) {
    await close();
    throw error;
  }
  return { queue, connection, [Symbol.asyncDispose]: close };
}
