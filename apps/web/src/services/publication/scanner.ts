import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as Schema from "effect/Schema";

const inventory = Schema.decodeUnknownSync(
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
  const result = await promisify(execFile)("/usr/local/bin/trivy", args, {
    env: Object.create(null),
    cwd: "/",
    timeout: 60000,
    signal,
    maxBuffer: 16 * 1024 * 1024,
    encoding: "utf8",
  });
  return result.stdout;
}

export async function scanRelease(
  type: "dependencies" | "image",
  target: string,
  signal: AbortSignal,
  run = offlineScan,
) {
  try {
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
    const report = inventory(await run(args, signal));
    return (
      !signal.aborted &&
      report.Results.some((item) => item.Packages?.length) &&
      report.Results.every((item) => !item.Vulnerabilities?.length)
    );
  } catch {
    return false;
  }
}
