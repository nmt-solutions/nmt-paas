import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import * as Effect from "effect/Effect";
import * as Data from "effect/Data";
import * as Schema from "effect/Schema";

class ScanUnavailable extends Data.TaggedError("ScanUnavailable") {}

const inventory = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      SchemaVersion: Schema.Literal(2),
      Results: Schema.Array(
        Schema.Struct({
          Target: Schema.NonEmptyString,
          Packages: Schema.optionalKey(
            Schema.Array(
              Schema.Struct({
                Name: Schema.NonEmptyString,
                Version: Schema.NonEmptyString,
              }),
            ),
          ),
          Vulnerabilities: Schema.optionalKey(Schema.Array(Schema.Unknown)),
        }),
      ),
    }),
  ),
);

async function offlineScan(args: string[], signal: AbortSignal) {
  // No source-controlled config, ignore rules, repository scripts, network
  // updates, ambient provider settings or diagnostic output in this process.
  const result = promisify(execFile)("/usr/local/bin/trivy", args, {
    env: Object.create(null),
    cwd: "/",
    windowsHide: true,
    killSignal: "SIGKILL",
    signal,
    maxBuffer: 16 * 1024 * 1024,
    encoding: "utf8",
  });
  // execFile rejects on abort before the child closes its output pipes.
  const closed = new Promise<void>((resolve) => {
    result.child.once("close", () => resolve());
  });
  result.child.stdin?.end();
  try {
    return (await result).stdout;
  } finally {
    await closed;
  }
}

export async function scanRelease(
  type: "dependencies" | "image",
  target: string,
  signal: AbortSignal,
  run = offlineScan,
) {
  if (signal.aborted) return false;
  const scan = Effect.gen(function* () {
    const args = [
      type === "image" ? "image" : "fs",
      "--quiet",
      "--disable-telemetry",
      "--offline-scan",
      "--skip-db-update",
      "--skip-java-db-update",
      "--cache-backend",
      "memory",
      "--cache-dir",
      "/var/lib/nmt/trivy",
      "--ignorefile",
      "/dev/null",
      "--format",
      "json",
      "--list-all-pkgs",
      "--scanners",
      "vuln",
      "--severity",
      "HIGH,CRITICAL",
    ];
    if (type === "image") args.push("--input");
    args.push(target);
    const output = yield* joinedRequest({
      try: (active) => run(args, active),
      catch: () => new ScanUnavailable(),
    });
    const report = yield* inventory(output);
    return (
      !signal.aborted &&
      report.Results.some((item) => item.Packages?.length) &&
      report.Results.every((item) => !item.Vulnerabilities?.length)
    );
  });
  const result = await Effect.runPromiseExit(
    scan.pipe(Effect.timeout("60 seconds")),
    { signal },
  );
  return result._tag === "Success" && result.value;
}
