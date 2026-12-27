import { joinedRequest } from "@repo/api-sdk/joined-request";
import { ownerConnection } from "@nmt/jobs/contract";
import { createTRPCClient, httpLink, TRPCClientError } from "@trpc/client";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import superjson from "superjson";
import type { AppRouter } from "../src/trpc/routers/_app";
import { releaseErrors } from "../src/trpc/release-errors.mjs";
import { interrupted, readConsoleInput } from "./console-input.mjs";

const uuid = Schema.String.check(Schema.isUUID());
const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const commitId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/));
const target = [
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 2147483647 }),
  ),
  uuid,
  uuid,
  commitId,
] as const;
const command = Schema.Union([
  Schema.Tuple(target),
  Schema.Tuple([
    ...target,
    Schema.Literals(["--acknowledge", "--force"]),
    digest,
  ]),
]);

const connection = Schema.fromJsonString(ownerConnection);

// The console status also includes history, logs and other actions. Decode
// only the review and receipt fields meant for the command's JSON output.
const reviewFields = {
  decision: Schema.Literals(["apply", "acknowledge", "force"]),
  review: digest,
  warnings: Schema.Array(Schema.String),
  buildOnly: Schema.Boolean,
};
const operation = Schema.Struct({
  ...reviewFields,
  requestId: uuid,
  commit: commitId,
  selection: digest,
  state: Schema.Literals([
    "queued",
    "waiting",
    "reserved",
    "expired",
    "released",
    "rejected",
    "recovery",
  ]),
  reason: Schema.NullOr(
    Schema.Literals([
      "account",
      "host",
      "allowance",
      "size",
      "source",
      "storage",
    ]),
  ),
  outcome: Schema.optional(Schema.String),
});
const releaseStatus = Schema.Struct({
  enabled: Schema.Boolean,
  status: Schema.String,
  provenance: Schema.NullOr(Schema.Struct({ releaseId: uuid })),
  commit: Schema.optional(commitId),
  selection: digest,
  branch: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  requested: Schema.NullOr(operation),
  proposal: Schema.Struct({
    ...reviewFields,
    job: Schema.Boolean,
    held: Schema.Int,
    apiChange: Schema.optional(
      Schema.Struct({
        serviceId: uuid,
        name: Schema.String,
        releaseId: uuid,
        commit: commitId,
        rollback: Schema.Boolean,
      }),
    ),
  }),
});

class ApplyError extends Schema.TaggedError<ApplyError>()("ApplyError", {
  message: Schema.String,
}) {}

const connect = Effect.fn("connect")(function* () {
  const unavailable = new ApplyError({
    message: "A console session is required on standard input.",
  });
  const input = yield* readConsoleInput().pipe(
    Effect.mapError(() => unavailable),
  );
  const { origin, session } = yield* Schema.decodeUnknownEffect(connection, {
    onExcessProperty: "error",
  })(input).pipe(Effect.mapError(() => unavailable));
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: origin + "/api/trpc",
        transformer: superjson,
        headers: { Origin: origin, Cookie: "__Host-nmt-session=" + session },
        fetch: (url, options) =>
          fetch(url, {
            ...options,
            redirect: "error",
            signal: options?.signal
              ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)])
              : AbortSignal.timeout(15000),
          }),
      }),
    ],
  }).project;
});

const apply = Effect.fn("apply")(function* (args: string[]) {
  const [projectId, serviceId, requestId, commit, flag, review] =
    yield* Schema.decodeUnknownEffect(command)(args).pipe(
      Effect.mapError(
        () =>
          new ApplyError({
            message:
              "Usage: apply <project> <service> <request-id> <commit> [--acknowledge <review> | --force <review>]",
          }),
      ),
    );
  const client = yield* connect();
  const input = { projectId, serviceId, requestId };
  const status = yield* joinedRequest({
    try: async (signal) =>
      Schema.decodeUnknownSync(releaseStatus)(
        await client.releaseStatus.query(input, { signal }),
      ),
    catch: () =>
      new ApplyError({
        message: "Cannot read the release. Check your session and service.",
      }),
  });
  if (!status.enabled) {
    return yield* new ApplyError({
      message: releaseErrors.checks,
    });
  }
  const original = status.requested;
  if (
    (original && original.requestId !== requestId) ||
    commit !== (original?.commit ?? status.commit)
  ) {
    return yield* new ApplyError({
      message: "Check the selected commit and request ID.",
    });
  }
  if (!original && !flag && status.proposal.warnings.length) {
    yield* Console.log(
      JSON.stringify({
        ...input,
        commit,
        repository: status.repository,
        branch: status.branch,
        ...status.proposal,
        retryWith:
          "--" + status.proposal.decision + " " + status.proposal.review,
      }),
    );
    return 2;
  }
  const proposal = original ?? status.proposal;
  const decision =
    flag === "--force"
      ? "force"
      : flag === "--acknowledge"
        ? "acknowledge"
        : "apply";
  if (decision !== proposal.decision || (flag && review !== proposal.review)) {
    return yield* new ApplyError({
      message: "Review the current warnings for this request.",
    });
  }
  const selection = original?.selection ?? status.selection;
  const unconfirmed = () =>
    new ApplyError({
      message:
        "Release unconfirmed. Check access and retry with the same request ID.",
    });
  const reply = yield* joinedRequest({
    try: (signal) =>
      client.requestRelease.mutate(
        {
          ...input,
          selection,
          buildOnly: proposal.buildOnly,
          decision,
          review: proposal.review,
        },
        { signal },
      ),
    catch: (error) => {
      if (
        error instanceof TRPCClientError &&
        Object.values(releaseErrors).includes(error.message)
      ) {
        return new ApplyError({ message: error.message });
      }
      return unconfirmed();
    },
  });
  const result = yield* Schema.decodeUnknownEffect(operation)(reply).pipe(
    Effect.mapError(unconfirmed),
  );
  if (
    result.requestId !== requestId ||
    result.commit !== commit ||
    result.selection !== selection ||
    result.decision !== decision ||
    result.review !== proposal.review ||
    result.buildOnly !== proposal.buildOnly
  ) {
    return yield* unconfirmed();
  }
  // The dialog describes the latest release. Never attribute its status to
  // a historical replay or a reservation that advanced during this request.
  const current =
    status.provenance?.releaseId === requestId &&
    original?.state === result.state &&
    original.outcome === result.outcome;
  yield* Console.log(
    JSON.stringify({ ...result, status: current ? status.status : undefined }),
  );
  return result.state === "rejected" || result.state === "expired" ? 1 : 0;
});

process.exitCode = await Effect.runPromise(
  Effect.raceFirst(interrupted, apply(process.argv.slice(2))).pipe(
    Effect.catch((error) => Console.error(error.message).pipe(Effect.as(1))),
  ),
);
