import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { encodeRuntimeLogEvent } from "@repo/api-sdk/runtime-logs";
import type { APIHandler } from "../../../models/api-handler.model.js";
import { runHostRequest } from "../../../models/host-request.js";
import { docker } from "../../../docker/docker.js";
import { RuntimeHost } from "../../../docker/runtime.js";

const id = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
);
const selection = Schema.Struct({ deploymentId: id, appId: id });
const runtime = Schema.Struct({
  Id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  Name: Schema.String,
  Config: Schema.Struct({
    Labels: Schema.Record(Schema.String, Schema.String),
  }),
});

class LogFailure extends Schema.TaggedError<LogFailure>()("LogFailure", {}) {}

function lines(emit: (line: string) => void) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  return {
    write(chunk: Buffer) {
      pending += decoder.write(chunk);
      let newline: number;
      while ((newline = pending.indexOf("\n")) !== -1) {
        emit(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
    },
    end() {
      pending += decoder.end();
      if (pending) emit(pending);
    },
  };
}

function frames(emit: (line: string) => void) {
  const stdout = lines(emit);
  const stderr = lines(emit);
  let remaining = 1_048_576;
  let pending: Buffer = Buffer.alloc(0);
  return {
    write(chunk: Uint8Array) {
      if (pending.length + chunk.length > remaining) throw new LogFailure();
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 8) {
        // Charge the header too. Never wait for an impossible payload.
        const length = pending.readUInt32BE(4) + 8;
        if (length > remaining || (pending[0] !== 1 && pending[0] !== 2)) {
          throw new LogFailure();
        }
        if (pending.length < length) return;
        const output = pending[0] === 1 ? stdout : stderr;
        output.write(pending.subarray(8, length));
        remaining -= length;
        pending = pending.subarray(length);
      }
    },
    end() {
      if (pending.length) throw new LogFailure();
      stdout.end();
      stderr.end();
    },
  };
}

const follow = Effect.fn("followRuntimeLogs")(function* (
  { appId, deploymentId }: typeof selection.Type,
  write: (data: string) => void,
) {
  const host = yield* RuntimeHost;
  const current = yield* Schema.decodeUnknownEffect(runtime)(
    yield* host.inspect(`deployment-${deploymentId}`),
  );
  const labels = current.Config.Labels;
  if (
    current.Name !== "/deployment-" + deploymentId ||
    labels["nmt.app-id"] !== String(appId) ||
    labels["nmt.deployment-id"] !== String(deploymentId) ||
    (labels["nmt.artifact"] !== undefined &&
      labels["nmt.artifact"] !== "runtime")
  ) {
    return yield* new LogFailure();
  }
  const source = yield* host.logs(current.Id);
  yield* Effect.acquireRelease(
    Effect.sync(() => setInterval(() => write(": heartbeat\n\n"), 15_000)),
    (timer) => Effect.sync(() => clearInterval(timer)),
  );

  const output = frames((text) =>
    write(encodeRuntimeLogEvent({ type: "log", text })),
  );
  const chunks = Stream.fromReadableStream<Uint8Array, LogFailure>({
    evaluate: () =>
      Readable.toWeb(source, {
        strategy: { highWaterMark: 1 },
      }) as ReadableStream<Uint8Array>,
    onError: () => new LogFailure(),
  });
  yield* Stream.runForEach(chunks, (chunk) =>
    Effect.try(() => output.write(chunk)),
  );
  yield* Effect.try(() => output.end());
});

export const streamRuntimeLogs: APIHandler = async (req, res) => {
  const parsed = Schema.decodeUnknownOption(selection)(req.params);
  if (parsed._tag === "None") {
    return res.status(400).json({
      status: "error",
      statusCode: 400,
      message: "Invalid deployment ID.",
      data: null,
      errors: null,
    });
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const write = (data: string) => {
    if (!res.writableEnded && !res.destroyed) res.write(data);
  };
  write(": connected\n\n");
  write(
    encodeRuntimeLogEvent({
      type: "runtime",
      deploymentId: parsed.value.deploymentId,
    }),
  );

  const reason = await runHostRequest(
    res,
    follow(parsed.value, write).pipe(
      Effect.scoped,
      Effect.provide(RuntimeHost.layer(docker)),
      Effect.timeout("5 minutes"),
      Effect.match({
        onSuccess: () => "eof" as const,
        onFailure: () => "error" as const,
      }),
    ),
  );
  if (!reason) return;
  if (reason === "error") {
    write(
      encodeRuntimeLogEvent({
        type: "error",
        message: "Failed to read deployment logs.",
      }),
    );
  }
  write(encodeRuntimeLogEvent({ type: "end", reason }));
  res.end();
};
