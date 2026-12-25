import {
  authorize,
  verificationKey,
} from "../../../tests/node-credentials.mjs";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer, type Server } from "node:http";
import { EventEmitter, once } from "node:events";
import express from "express";

let dockerServer: Server;
let apiServer: Server;
let apiUrl: string;
const dockerEvents = new EventEmitter();

async function within<T>(promise: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Subscription did not close within 1s")),
          1000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

function frame(line: string | Buffer, stream = 1) {
  const payload = Buffer.from(line);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

before(async () => {
  // Dockerode uses its real HTTP transport against a disposable Docker API fixture.
  dockerServer = createServer((req, res) => {
    const inspect = /^\/containers\/deployment-(\d+)\/json$/.exec(
      req.url ?? "",
    );
    if (inspect) {
      const deployment = inspect[1]!;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          Id: deployment.padStart(64, "0"),
          Name: "/deployment-" + deployment,
          Config: {
            Labels: {
              "nmt.artifact": "runtime",
              "nmt.deployment-id": deployment,
              "nmt.app-id": "1",
            },
          },
        }),
      );
      return;
    }
    const id = /\/containers\/0*(\d+)\/logs\?/.exec(req.url ?? "")?.[1];
    assert.ok(id);
    res.once("close", () => dockerEvents.emit(`close:${id}`));
    dockerEvents.emit(`open:${id}`);
    if (id === "2") return; // Docker has not returned its response headers yet.
    res.writeHead(200, { "Content-Type": "application/vnd.docker.raw-stream" });
    if (id === "12") {
      const header = Buffer.alloc(8);
      header[0] = 1;
      header.writeUInt32BE(1_048_576, 4);
      res.write(header);
      return;
    }
    if (id === "11") {
      res.end(frame("x".repeat(1_048_577)));
      return;
    }
    if (id === "10") {
      res.end(frame("unfinished frame").subarray(0, 10));
      return;
    }
    if (id === "9") {
      const text = Buffer.from('hello 🌍 "quoted"\n\nlast line');
      const frames = Buffer.concat([
        frame(text.subarray(0, 8)),
        frame("stderr ", 2),
        frame(text.subarray(8, 18)),
        frame("finished\n", 2),
        frame(text.subarray(18)),
      ]);
      // Split Docker headers, payloads and the UTF-8 character on the wire.
      void (async () => {
        for (const byte of frames) {
          res.write(Buffer.from([byte]));
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        res.end();
      })();
      return;
    }
    if (id !== "1") {
      res.write(frame("still running\n"));
      if (id === "8") setImmediate(() => res.destroy());
      return;
    }
    res.end(frame("hello from runtime\n"));
  });
  const dockerUrl = await listen(dockerServer);
  Object.assign(process.env, {
    DOCKER_HOST: dockerUrl,
    API_APP_PORT: "0",
    NODE_VERIFICATION_KEY: verificationKey,
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: "1",
    REDIS_PASSWORD: "fixture-unused",
  });
  const { default: logsRouter } =
    await import("../src/router/v1/logs.router.js");
  const { requireApiAuth } =
    await import("../src/controllers/v1/authentication/auth.js");
  const app = express();
  app.use("/api/v1/logs", requireApiAuth, logsRouter);
  apiServer = createServer(app);
  apiUrl = await listen(apiServer);
});

test("closing a subscription while Docker is opening cancels the upstream HTTP request", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const opened = once(dockerEvents, "open:2");
  const closed = once(dockerEvents, "close:2");
  const response = await fetch(`${apiUrl}/api/v1/logs/stream/1/2`, {
    headers: {
      Authorization: await authorize(
        `${apiUrl}/api/v1/logs/stream/1/2`,
        "",
        "GET",
      ),
    },
    signal: AbortSignal.timeout(3000),
  });
  await within(opened);
  await response.body?.cancel();
  await within(closed);
});

after(async () => {
  for (const server of [apiServer, dockerServer]) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("host returns runtime output and closes the HTTP subscription after Docker EOF", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const response = await fetch(`${apiUrl}/api/v1/logs/stream/1/1`, {
    headers: {
      Authorization: await authorize(
        `${apiUrl}/api/v1/logs/stream/1/1`,
        "",
        "GET",
      ),
    },
    signal: AbortSignal.timeout(1000),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/event-stream");
  assert.equal(
    await response.text(),
    ': connected\n\nevent: runtime\ndata: {"deploymentId":1}\n\ndata: "hello from runtime"\n\nevent: end\ndata: {"reason":"eof"}\n\n',
  );
});

test("active subscriptions retain output and heartbeats and repeated disconnects release Docker readers", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (let id = 3; id < 8; id++) {
    const closed = once(dockerEvents, `close:${id}`);
    const response = await fetch(`${apiUrl}/api/v1/logs/stream/1/${id}`, {
      headers: {
        Authorization: await authorize(
          `${apiUrl}/api/v1/logs/stream/1/${id}`,
          "",
          "GET",
        ),
      },
      signal: AbortSignal.timeout(3000),
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let output = "";
    while (!output.includes('data: "still running"')) {
      const chunk = await within(reader.read());
      assert.equal(chunk.done, false);
      output += decoder.decode(chunk.value);
    }
    t.mock.timers.tick(15_000);
    const heartbeat = await within(reader.read());
    assert.match(decoder.decode(heartbeat.value), /: heartbeat\n\n/);
    await reader.cancel();
    await within(closed);
  }
});

test("an interrupted Docker connection ends its HTTP subscription", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const response = await fetch(`${apiUrl}/api/v1/logs/stream/1/8`, {
    headers: {
      Authorization: await authorize(
        `${apiUrl}/api/v1/logs/stream/1/8`,
        "",
        "GET",
      ),
    },
    signal: AbortSignal.timeout(1000),
  });
  await response.text();
});

test("fragmented Docker frames preserve UTF-8, per-stream partial lines and the final unterminated line", async () => {
  const response = await fetch(`${apiUrl}/api/v1/logs/stream/1/9`, {
    headers: {
      Authorization: await authorize(
        `${apiUrl}/api/v1/logs/stream/1/9`,
        "",
        "GET",
      ),
    },
    signal: AbortSignal.timeout(3000),
  });
  const output = await response.text();
  assert.deepEqual(
    output.split("\n").filter((line) => line.startsWith('data: "')),
    [
      'data: "stderr finished"',
      'data: "hello 🌍 \\"quoted\\""',
      'data: ""',
      'data: "last line"',
    ],
  );
});

test("a subscription identifies its runtime and distinguishes clean EOF from a Docker failure", async () => {
  for (const [id, reason] of [
    [1, "eof"],
    [8, "error"],
    [10, "error"],
  ] as const) {
    const response = await fetch(`${apiUrl}/api/v1/logs/stream/1/${id}`, {
      headers: {
        Authorization: await authorize(
          `${apiUrl}/api/v1/logs/stream/1/${id}`,
          "",
          "GET",
        ),
      },
      signal: AbortSignal.timeout(1000),
    });
    const output = await response.text();
    assert.match(
      output,
      new RegExp(`event: runtime\\ndata: \\{"deploymentId":${id}\\}\\n\\n`),
    );
    assert.ok(output.endsWith(`event: end\ndata: {"reason":"${reason}"}\n\n`));
    assert.equal(output.includes("event: error\n"), reason === "error");
    if (reason === "error") {
      assert.match(
        output,
        /event: error\ndata: \{"message":"Failed to read deployment logs\."\}/,
      );
    }
  }
});

test("a signed log request for the wrong app never emits the runtime's output", async () => {
  const url = apiUrl + "/api/v1/logs/stream/2/1";
  const response = await fetch(url, {
    headers: { Authorization: await authorize(url, "", "GET") },
  });
  const events = await response.text();
  assert.match(events, /event: error/);
  assert.doesNotMatch(events, /hello from runtime/);
});

test("a log subscription closes before forwarding an oversized frame", async () => {
  const url = apiUrl + "/api/v1/logs/stream/1/11";
  const response = await fetch(url, {
    headers: { Authorization: await authorize(url, "", "GET") },
    signal: AbortSignal.timeout(3000),
  });
  const events = await response.text();
  assert.match(events, /event: error/);
  assert.ok(events.length < 512);
});

test("a frame exceeding the remaining allowance closes the host connection before its payload arrives", async () => {
  const closed = once(dockerEvents, "close:12");
  const url = apiUrl + "/api/v1/logs/stream/1/12";
  const response = await fetch(url, {
    headers: { Authorization: await authorize(url, "", "GET") },
    signal: AbortSignal.timeout(3000),
  });
  try {
    await within(closed);
    assert.match(
      await response.text(),
      /event: end\ndata: \{"reason":"error"\}/,
    );
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
  }
});
