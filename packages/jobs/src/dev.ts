#!/usr/bin/env node
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createInterface } from "node:readline";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schema from "effect/Schema";
import { taskId } from "./contract.js";
import { serialize } from "./index.js";
import {
  checkDevelopmentData,
  limits,
  LocalJobs,
  LocalProblem,
} from "./development/runner.js";

const submission = Schema.fromJsonString(
  Schema.Struct({ taskId, payload: Schema.Json }),
);
const credential = Schema.is(
  Schema.String.check(Schema.isPattern(/^Bearer nmt_local_[a-f0-9]{64}$/)),
);

const readSubmission = Effect.fnUntraced(function* (request: IncomingMessage) {
  const raw = yield* Effect.tryPromise(async () => {
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > limits.maxPayloadBytes + 1024)
        throw new Error("Input too large");
      parts.push(chunk);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(parts),
    );
  });
  const input = yield* Schema.decodeUnknownEffect(submission)(raw, {
    onExcessProperty: "error",
  });
  const json = yield* Effect.try(() =>
    serialize(input.payload, limits.maxPayloadBytes),
  );
  yield* checkDevelopmentData(json);
  return input;
});

const loadAssets = Effect.gen(function* () {
  const assets = new Map<string, [string, Buffer]>();
  for (const [path, file, type] of [
    ["/", "index.html", "text/html"],
    ["/client.js", "client.js", "text/javascript"],
    ["/style.css", "style.css", "text/css"],
  ] as const) {
    const data = yield* Effect.tryPromise(() =>
      readFile(new URL("../development/" + file, import.meta.url)),
    );
    assets.set(path, [type, data]);
  }
  return assets;
});

const program = Effect.gen(function* () {
  const jobs = yield* LocalJobs;
  const assets = yield* loadAssets;
  let origin = "";
  let approved: string | undefined;
  let pending: string | undefined;

  const handle = Effect.fnUntraced(function* (
    request: IncomingMessage,
    response: ServerResponse,
  ) {
    const headers = request.headers;
    const path = request.url ?? "";
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (
      "http://" + headers.host !== origin ||
      (headers.origin && headers.origin !== origin) ||
      ![undefined, "same-origin", "none"].includes(headers["sec-fetch-site"])
    ) {
      response.writeHead(403).end();
      return;
    }
    const asset = assets.get(path);
    if (request.method === "GET" && asset) {
      response
        .writeHead(200, { "Content-Type": asset[0] + "; charset=utf-8" })
        .end(asset[1]);
      return;
    }
    if (
      request.method !== "POST" ||
      headers.origin !== origin ||
      headers.cookie ||
      !["/state", "/run"].includes(path)
    ) {
      response.writeHead(403).end();
      return;
    }
    const bearer = headers.authorization;
    if (!credential(bearer)) {
      response.writeHead(401).end();
      return;
    }
    const fingerprint = createHash("sha256").update(bearer).digest("hex");
    response.setHeader("Content-Type", "application/json");
    if (!approved && path === "/state") {
      if (!pending) {
        pending = fingerprint;
        console.log(
          "Press Enter if the browser shows " + pending.slice(0, 8) + ".",
        );
      }
      if (pending === fingerprint) {
        response.end(JSON.stringify({ pair: pending.slice(0, 8) }));
        return;
      }
    }
    if (approved !== fingerprint) {
      response.writeHead(401).end();
      return;
    }
    if (path === "/run") {
      const input = yield* readSubmission(request);
      const result = yield* jobs.start(input.taskId, input.payload);
      if (result !== "started") {
        response.writeHead(result === "missing" ? 404 : 409).end();
        return;
      }
      response.statusCode = 202;
    }
    response.end(JSON.stringify(jobs.status()));
  });

  const runRequest = yield* FiberSet.makeRuntime();
  const server = createServer((request, response) => {
    const disconnected = new AbortController();
    const close = () => disconnected.abort();
    response.once("close", close);
    runRequest(
      handle(request, response).pipe(
        Effect.catchCause(() =>
          Effect.sync(() => {
            if (!response.destroyed) response.writeHead(400).end();
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            response.off("close", close);
          }),
        ),
      ),
      { signal: disconnected.signal },
    );
  });
  yield* Effect.addFinalizer(() =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
  server.listen(0, "127.0.0.1");
  yield* Effect.tryPromise(() => once(server, "listening"));
  const address = server.address();
  if (!address || typeof address === "string")
    return yield* new LocalProblem({ message: "Loopback unavailable." });
  origin = "http://127.0.0.1:" + address.port;
  console.log("Local development · " + origin);
  yield* Effect.callback<void>((resume) => {
    const lines = createInterface({ input: process.stdin });
    const remove = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      lines.off("close", stop);
      lines.off("SIGINT", stop);
      lines.close();
    };
    function stop() {
      remove();
      resume(Effect.void);
    }
    lines.on("line", (line) => {
      if (line === "q") stop();
      if (line === "" && pending && !approved) {
        approved = pending;
        console.log("Browser connected. Enter q to stop.");
      }
    });
    lines.once("close", stop);
    lines.once("SIGINT", stop);
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return Effect.sync(remove);
  });
});

await Effect.runPromise(
  program.pipe(
    Effect.scoped,
    Effect.provide(LocalJobs.layer),
    Effect.catch((error) =>
      Effect.sync(() => {
        console.error(
          error instanceof LocalProblem
            ? error.message
            : "Check the service root, tasks and installed dependencies.",
        );
        process.exitCode = 1;
      }),
    ),
  ),
);
