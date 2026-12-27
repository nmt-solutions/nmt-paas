import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshot } from "./snapshot.js";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { type definition, report, waitSeconds } from "../contract.js";
import { serialize } from "../index.js";

// Local sessions use the Free JSON, time and wait budgets from catalog 2026-11-07.3.
export const limits = {
  maxPayloadBytes: 256_000,
  maxResultBytes: 1_000_000,
  maxCheckpointBytes: 64_000,
  maxWaitsPerRun: 100,
  maxTaskAttemptSeconds: 900,
  maxRunLifetimeSeconds: 604_800,
};

type Task = typeof definition.Type;

type LocalRun = {
  id: string;
  taskId: string;
  state: "Running" | "Waiting" | "Succeeded" | "Failed";
  attempts: number;
  checkpoints: number;
  resumesAt?: number;
  result?: string;
  message?: string;
};

export class LocalProblem extends Schema.TaggedError<LocalProblem>()(
  "LocalProblem",
  {
    message: Schema.String,
  },
) {}

export const checkDevelopmentData = Effect.fnUntraced(function* (json: string) {
  if (/nmt_(?:local_[a-f0-9]{64}|jobs_[A-Za-z0-9_-]{43})/.test(json)) {
    return yield* new LocalProblem({
      message: "Keep Jobs credentials out of local data.",
    });
  }
});

type Workspace = Awaited<ReturnType<typeof snapshot>>;

const workspace = Effect.fnUntraced(function* () {
  if (!process.allowedNodeEnvironmentFlags.has("--allow-net")) {
    return yield* new LocalProblem({
      message: "Use Node 26 with support for network restrictions.",
    });
  }
  const directory = yield* Effect.acquireRelease(
    Effect.tryPromise(() => mkdtemp(join(tmpdir(), "nmt-jobs-"))),
    (path) =>
      Effect.tryPromise(() =>
        rm(path, { recursive: true, force: true, maxRetries: 4 }),
      ).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            console.error(
              "Could not remove the local Jobs temporary directory.",
            );
            process.exitCode = 1;
          }),
        ),
      ),
  );
  return yield* Effect.tryPromise(() => snapshot(directory)).pipe(
    Effect.uninterruptible,
  );
});

const guest = Effect.fnUntraced(function* (
  space: Workspace,
  command: "discover" | "execute",
  input: unknown,
  timeout: number,
) {
  const request = join(space.cwd, "." + randomUUID());
  const response = join(space.cwd, "." + randomUUID());
  yield* Effect.tryPromise(() =>
    writeFile(request, JSON.stringify(input), { flag: "wx", mode: 0o600 }),
  ).pipe(Effect.uninterruptible);
  const child = yield* Effect.acquireRelease(
    Effect.try(() => {
      const processHandle = spawn(
        process.execPath,
        [
          "--permission",
          ...space.reads.map((path) => "--allow-fs-read=" + path),
          "--allow-fs-write=" + response,
          join(space.sdk, command + ".js"),
          request,
          response,
        ],
        {
          cwd: space.cwd,
          env: {},
          stdio: "ignore",
          windowsHide: true,
          timeout,
          killSignal: "SIGKILL",
        },
      );
      // The close event follows spawn errors and stdio teardown. Do not let
      // an early error release the workspace while the child still owns it.
      const exited = new Promise<number | null>((resolve) => {
        processHandle.on("error", () => {});
        processHandle.once("close", resolve);
      });
      return { processHandle, exited };
    }),
    ({ processHandle, exited }) =>
      Effect.promise(async () => {
        if (
          processHandle.exitCode === null &&
          processHandle.signalCode === null
        )
          processHandle.kill("SIGKILL");
        await exited;
        await Promise.all(
          [request, response].map((path) => rm(path, { force: true })),
        );
      }),
  );
  const code = yield* Effect.promise(() => child.exited);
  if (code !== 0)
    return yield* new LocalProblem({
      message: "The local process stopped. Check imports and time limits.",
    });
  return yield* Effect.tryPromise(async () => {
    const file = await lstat(response);
    if (!file.isFile() || file.size > limits.maxResultBytes + 128)
      throw new Error("Invalid guest response");
    return readFile(response, "utf8");
  }).pipe(Effect.uninterruptible);
}, Effect.scoped);

const discover = Effect.fnUntraced(function* () {
  const space = yield* workspace();
  const data = yield* guest(space, "discover", space.modules, 30_000);
  yield* checkDevelopmentData(data);
  const discovery = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(report),
  )(data);
  if ("error" in discovery)
    return yield* new LocalProblem({
      message: "Check " + discovery.error + " in " + discovery.module,
    });
  const tasks = new Map<string, Task>();
  for (const task of discovery.tasks) {
    const previous = tasks.get(task.id);
    if (previous) {
      return yield* new LocalProblem({
        message: `Duplicate task ID ${task.id} in ${previous.module}#${previous.exportName} and ${task.module}#${task.exportName}. Rename one task.`,
      });
    }
    tasks.set(task.id, task);
  }
  if (!tasks.size)
    return yield* new LocalProblem({
      message: "Export a task from @nmt/jobs in tasks/.",
    });
  return { space, tasks };
});

const decodeOutput = Effect.fnUntraced(function* (raw: string, limit: number) {
  const value = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Json),
  )(raw);
  const json = yield* Effect.try(() => serialize(value, limit));
  if (json !== raw) {
    return yield* new LocalProblem({ message: "Invalid local response." });
  }
  yield* checkDevelopmentData(json);
  return value;
});

const execute = Effect.fnUntraced(function* (
  space: Workspace,
  task: Task,
  payload: unknown,
  run: LocalRun,
) {
  const deadline =
    (yield* Clock.currentTimeMillis) + limits.maxRunLifetimeSeconds * 1000;
  const timeout = Math.min(
    task.resources?.timeoutSeconds ?? limits.maxTaskAttemptSeconds,
    limits.maxTaskAttemptSeconds,
  );
  let checkpoint: unknown;
  while (true) {
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    if (remaining <= 0)
      return yield* new LocalProblem({ message: "Local deadline reached." });
    run.state = "Running";
    run.attempts++;
    const token = randomBytes(32).toString("hex");
    const output = yield* guest(
      space,
      "execute",
      {
        module: task.module,
        exportName: task.exportName,
        id: task.id,
        payload,
        checkpoint,
        token,
        maxCheckpointBytes: limits.maxCheckpointBytes,
        maxResultBytes: limits.maxResultBytes,
      },
      Math.min(remaining, timeout * 1000),
    );
    if (
      !output.startsWith(token + "\n") ||
      output.includes(token, token.length)
    ) {
      return yield* new LocalProblem({ message: "Invalid local response." });
    }
    const result = output.slice(token.length + 1);
    if (!result)
      return yield* new LocalProblem({
        message: "Check your handler, JSON result and checkpoint limits.",
      });
    const wait = /^wait:([1-9][0-9]{0,5}):/.exec(result);
    if (!wait) {
      yield* decodeOutput(result, limits.maxResultBytes);
      run.result = result;
      run.state = "Succeeded";
      return;
    }
    const seconds = yield* Schema.decodeUnknownEffect(waitSeconds)(
      Number(wait[1]),
    );
    const resumesAt = (yield* Clock.currentTimeMillis) + seconds * 1000;
    if (run.checkpoints >= limits.maxWaitsPerRun || resumesAt >= deadline) {
      return yield* new LocalProblem({
        message: "This wait exceeds the local run limits.",
      });
    }
    checkpoint = yield* decodeOutput(
      result.slice(wait[0].length),
      limits.maxCheckpointBytes,
    );
    run.checkpoints++;
    run.resumesAt = resumesAt;
    run.state = "Waiting";
    yield* Effect.sleep(seconds * 1000);
    delete run.resumesAt;
  }
});

// The session owns the snapshot, run and guest lifetime. Closing a browser
// request cannot interrupt a wait or start another attempt.
const session = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const { tasks, space } = yield* discover();
  let latest: LocalRun | undefined;
  const status = () => ({ tasks: [...tasks.keys()], latest });

  const start = Effect.fnUntraced(function* (taskId: string, payload: unknown) {
    const task = tasks.get(taskId);
    if (!task) return "missing";
    if (latest?.state === "Running" || latest?.state === "Waiting")
      return "busy";
    const run: LocalRun = {
      id: "local_" + randomUUID(),
      taskId,
      state: "Running",
      attempts: 0,
      checkpoints: 0,
    };
    latest = run;
    yield* execute(space, task, payload, run).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          run.state = "Failed";
          run.message =
            error instanceof LocalProblem
              ? error.message
              : "Could not run this task locally.";
        }),
      ),
      Effect.forkIn(scope),
    );
    return "started";
  });
  return { start, status };
});

export class LocalJobs extends Context.Service<
  LocalJobs,
  Effect.Success<typeof session>
>()("@nmt/jobs/development/LocalJobs") {
  static readonly layer = Layer.effect(LocalJobs, session);
}
