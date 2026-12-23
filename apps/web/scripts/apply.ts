import { createTRPCClient, httpLink } from "@trpc/client";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import superjson from "superjson";
import type { AppRouter } from "../src/trpc/routers/_app";

const uuid = Schema.String.check(Schema.isUUID());
const target = [
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 2147483647 }),
  ),
  uuid,
  uuid,
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
] as const;
const command = Schema.Union([
  Schema.Tuple(target),
  Schema.Tuple([
    ...target,
    Schema.Literals(["--acknowledge", "--force"]),
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  ]),
]);

// The authenticated launcher supplies the origin and its sealed session
// together. Neither an argument nor a redirect may choose a new destination.
const connection = Schema.fromJsonString(
  Schema.Struct({
    origin: Schema.String.check(
      Schema.makeFilter((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return (
          value === url.origin &&
          (url.protocol === "https:" ||
            (url.protocol === "http:" && url.hostname === "localhost"))
        );
      }),
    ),
    session: Schema.NonEmptyString.check(
      Schema.isPattern(/^[\x21-\x7e]+$/),
      Schema.isMaxLength(16384),
      Schema.makeFilter((value) => !value.includes(";")),
    ),
  }),
);

class ApplyError extends Schema.TaggedError<ApplyError>()("ApplyError", {
  message: Schema.String,
}) {}

const connect = Effect.fn("connect")(function* () {
  const unavailable = new ApplyError({
    message: "A console session is required on standard input.",
  });
  const input = yield* Effect.tryPromise({
    try: async () => {
      let input = "";
      for await (const chunk of process.stdin.setEncoding("utf8")) {
        input += chunk;
        if (input.length > 20000) throw unavailable;
      }
      return input;
    },
    catch: () => unavailable,
  });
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
            signal: AbortSignal.timeout(15000),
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
  const status = yield* Effect.tryPromise({
    try: () => client.releaseStatus.query(input),
    catch: () =>
      new ApplyError({
        message: "Cannot read the release. Check your session and service.",
      }),
  });
  if (!status.enabled) {
    return yield* new ApplyError({
      message: "Release checks are still pending.",
    });
  }
  const original = status.requested;
  if (commit !== (original?.commit ?? status.commit)) {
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
  const result = yield* Effect.tryPromise({
    try: () =>
      client.requestRelease.mutate({
        ...input,
        selection: original?.selection ?? status.selection,
        buildOnly: proposal.buildOnly,
        decision,
        review: proposal.review,
      }),
    catch: () =>
      new ApplyError({
        message:
          "Release unconfirmed. Check access and retry with the same request ID.",
      }),
  });
  yield* Console.log(JSON.stringify(result));
  return result.state === "rejected" || result.state === "expired" ? 1 : 0;
});

process.exitCode = await Effect.runPromise(
  apply(process.argv.slice(2)).pipe(
    Effect.catch((error) => Console.error(error.message).pipe(Effect.as(1))),
  ),
);
