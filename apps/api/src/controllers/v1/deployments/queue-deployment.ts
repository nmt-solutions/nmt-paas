import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import z from "zod";
import type { APIHandler } from "../../../models/api-handler.model.js";
import { runHostRequest } from "../../../models/host-request.js";
import { DeploymentEnqueueConflict, openDeploymentQueue } from "@repo/queues";
import {
  QueueDeploymentSchema,
  type QueueDeploymentReqBody,
  type ValidationErrors,
} from "@repo/api-sdk/models/deployment-queue";

// Retain the Go contract for finite nonnegative numbers, including fractional
// spellings. Only the two fields below may reach the queue.
const envelope = Schema.Struct({
  userId: Schema.NonEmptyString,
  deploymentId: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
});
const hostOption =
  /^(runtime|mounts?|binds?|volumes?|devices?|devicerequests?|docker|hostconfig|privileged|shell|command|entrypoint|maas|filesystem|networkmode)$/i;

class QueueUnavailable extends Data.TaggedError("QueueUnavailable") {}
class InvalidSubmission extends Data.TaggedError("InvalidSubmission")<{
  errors: ValidationErrors;
}> {}

export class DeploymentQueue extends Context.Service<
  DeploymentQueue,
  ReturnType<typeof openDeploymentQueue>
>()("api/deployments/DeploymentQueue") {
  static readonly layer = Layer.effect(
    DeploymentQueue,
    Effect.acquireRelease(Effect.sync(openDeploymentQueue), (queue) =>
      Effect.promise(() => queue.close()),
    ),
  );
}

const submit = Effect.fn("submitDeployment")(function* (
  body: unknown,
  publication: boolean,
) {
  if (Object.keys(body ?? {}).some((key) => hostOption.test(key))) {
    return yield* new InvalidSubmission({
      errors: {
        fieldErrors: {},
        formErrors: ["Host options are not allowed."],
      },
    });
  }
  const data = yield* Schema.decodeUnknownEffect(envelope)(body).pipe(
    Effect.mapError(() => {
      // Legacy clients depend on the SDK's exact field error vocabulary.
      const result = QueueDeploymentSchema.safeParse(body);
      return new InvalidSubmission({
        errors: result.success
          ? { fieldErrors: {}, formErrors: ["Invalid request"] }
          : z.flattenError(result.error),
      });
    }),
  );
  const queue = yield* DeploymentQueue;
  // A bounded Redis write cannot be recalled after transmission. Await its
  // outcome so an HTTP disconnect cannot orphan an in-flight enqueue.
  yield* Effect.tryPromise({
    try: () =>
      publication
        ? queue.enqueuePublication(data)
        : queue.enqueueDeployment(data),
    catch: (cause) =>
      cause instanceof DeploymentEnqueueConflict
        ? cause
        : new QueueUnavailable(),
  }).pipe(Effect.uninterruptible);
  return true as const;
});

export function queueHandler(
  queue: DeploymentQueue["Service"],
  publication: boolean,
): APIHandler<
  true,
  ValidationErrors | null,
  Record<string, string>,
  QueueDeploymentReqBody
> {
  return async (req, res) => {
    const result = await runHostRequest(
      res,
      submit(req.body, publication).pipe(
        Effect.provideService(DeploymentQueue, queue),
        Effect.result,
      ),
    );
    if (!result) return;
    if (result._tag === "Failure") {
      const error = result.failure;
      const invalid = error instanceof InvalidSubmission;
      const conflict = error instanceof DeploymentEnqueueConflict;
      const status = invalid ? 400 : conflict ? 409 : 503;
      res.status(status).send({
        status: "error",
        statusCode: status,
        message: invalid
          ? "Validation Errors"
          : conflict
            ? error.message
            : "Deployment queue is unavailable.",
        data: null,
        errors: invalid ? error.errors : null,
      });
      return;
    }
    res.status(201).send({
      status: "success",
      statusCode: 201,
      message: publication ? "Publication Queued" : "Deployment Queued",
      data: true,
      errors: null,
    });
  };
}
