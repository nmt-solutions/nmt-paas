import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { encodeRuntimeLogEvent } from "@repo/api-sdk/runtime-logs";
import { APIHandler } from "../../../models/api-handler.model.js";
import { docker, getDeploymentContainer } from "../../../docker/docker.js";

const streamLogs = async (
  appId: number,
  deploymentId: number,
  onLog: (line: string) => void,
  onEnd: (error?: Error) => void,
  signal: AbortSignal,
): Promise<() => void> => {
  const current = await getDeploymentContainer(deploymentId).inspect({
    abortSignal: signal,
  });
  const labels = current.Config.Labels;
  if (
    !/^[0-9a-f]{64}$/.test(current.Id) ||
    current.Name !== "/deployment-" + deploymentId ||
    labels?.["nmt.app-id"] !== String(appId) ||
    labels["nmt.deployment-id"] !== String(deploymentId) ||
    (labels["nmt.artifact"] !== undefined &&
      labels["nmt.artifact"] !== "runtime")
  ) {
    throw new Error("Unverified runtime");
  }
  const container = docker.getContainer(current.Id);

  const stream = await container.logs({
    follow: true,
    stdout: true,
    stderr: true,
    timestamps: true,
    tail: 100,
    abortSignal: signal,
  });

  if (!(stream instanceof Readable)) {
    throw new Error("Docker did not return a readable log stream.");
  }
  if (signal.aborted) {
    stream.destroy();
    return () => {};
  }

  const readLines = () => {
    const decoder = new StringDecoder("utf8");
    let pending = "";
    const write = (chunk: Buffer) => {
      pending += decoder.write(chunk);
      let newline: number;
      while ((newline = pending.indexOf("\n")) !== -1) {
        onLog(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
    };
    const end = () => {
      pending += decoder.end();
      if (pending) onLog(pending);
    };
    return { write, end };
  };
  const stdout = readLines();
  const stderr = readLines();
  let remaining = 1_048_576;
  let pending: Buffer = Buffer.alloc(0);
  stream.on("data", (chunk: Buffer) => {
    remaining -= chunk.length;
    if (remaining < 0) {
      stream.destroy(new Error("Log limit exceeded"));
      return;
    }
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 8) {
      const size = pending.readUInt32BE(4);
      if (size > 1_048_576 || (pending[0] !== 1 && pending[0] !== 2)) {
        stream.destroy(new Error("Invalid log frame"));
        return;
      }
      if (pending.length < size + 8) return;
      const payload = pending.subarray(8, size + 8);
      const output = pending[0] === 1 ? stdout : stderr;
      pending = pending.subarray(size + 8);
      output.write(payload);
    }
  });

  const close = () => {
    stream.destroy();
  };

  stream.on("error", (error) => {
    if (signal.aborted) return;
    onEnd(error);
  });
  stream.once("end", () => {
    if (pending.length) {
      onEnd(new Error("Incomplete Docker log frame."));
      return;
    }
    stdout.end();
    stderr.end();
    onEnd();
  });
  stream.once("close", () => onEnd(new Error("Docker log stream closed.")));

  return close;
};

export const streamRuntimeLogs: APIHandler = async (req, res) => {
  const deploymentId = Number(req.params.deploymentId);

  const appId = Number(req.params.appId);
  if (
    !Number.isSafeInteger(appId) ||
    appId <= 0 ||
    !Number.isSafeInteger(deploymentId) ||
    deploymentId <= 0
  ) {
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

  // Useful when behind nginx/Traefik/proxies.
  res.setHeader("X-Accel-Buffering", "no");

  res.flushHeaders();

  // Tell the browser the connection is alive.
  res.write(": connected\n\n");
  res.write(encodeRuntimeLogEvent({ type: "runtime", deploymentId }));

  let closeStream: (() => void) | undefined;
  let closed = false;
  const upstream = new AbortController();
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(": heartbeat\n\n");
    }
  }, 15_000);

  const deadline = setTimeout(
    () => finish(new Error("Log session expired")),
    300_000,
  );
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(deadline);
    res.off("close", cleanup);
    upstream.abort();
    closeStream?.();
    if (!res.writableEnded) res.end();
  };
  res.once("close", cleanup);
  const finish = (error?: Error) => {
    if (closed) return;
    if (error) {
      res.write(
        encodeRuntimeLogEvent({
          type: "error",
          message: "Failed to read deployment logs.",
        }),
      );
    }
    res.write(
      encodeRuntimeLogEvent({ type: "end", reason: error ? "error" : "eof" }),
    );
    cleanup();
  };

  try {
    closeStream = await streamLogs(
      appId,
      deploymentId,
      (line) => {
        if (res.writableEnded) {
          return;
        }

        res.write(encodeRuntimeLogEvent({ type: "log", text: line }));
      },
      finish,
      upstream.signal,
    );
    if (closed) closeStream();
  } catch (error) {
    if (closed) return;

    finish(
      error instanceof Error ? error : new Error("Docker logs unavailable."),
    );
    return;
  }
};
