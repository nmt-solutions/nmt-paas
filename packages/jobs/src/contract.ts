import * as Schema from "effect/Schema";

export const taskId = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/),
);
const positive = Schema.Int.check(Schema.isGreaterThan(0));
export const waitSeconds = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 604800 }),
);
export const trigger = Schema.Struct({
  taskId,
  idempotencyKey: Schema.String.check(Schema.isPattern(/^[!-~]{1,128}$/)),
  payload: Schema.Json,
});

export const receipt = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  version: positive,
  state: Schema.Literals(["queued", "running", "terminal"]),
  expired: Schema.Boolean,
});

export const ownerSubmission = Schema.Struct({
  projectId: positive.check(Schema.isLessThanOrEqualTo(2_147_483_647)),
  serviceId: receipt.fields.id,
  environmentId: receipt.fields.id,
  ...trigger.fields,
});

export const taskFailures = {
  scope: [404, "Task unavailable. Check your access."],
  task: [404, "Task unavailable. Check the current version."],
  conflict: [
    409,
    "This key was used for a different request. Choose a new key.",
  ],
  held: [409, "This version is on hold."],
  size: [409, "Check the task size and plan limits."],
  allowance: [
    429,
    "Usage quota exhausted. Wait for the monthly reset or upgrade your plan.",
  ],
  count: [429, "Your task queue is full. Try again later."],
  fanout: [429, "This run has reached its child task limit."],
  bytes: [429, "Your queue has no room for this input. Try again later."],
  objects: [429, "Storage limit reached. Free up space or upgrade your plan."],
  payload: [413, "Use JSON within the task’s input limit."],
  storage: [503, "Couldn’t confirm. Retry with the same key."],
  invalid: [400, "Check the task, JSON input and idempotency key."],
  session: [401, "Log in again."],
  runInput: [400, "Check the run ID."],
  key: [401, "Check your Jobs credential."],
} as const;

const failureMessage = Schema.Struct({ message: Schema.String });

// Do not turn proxy responses or unexpected server details into client
// diagnostics. Only return known messages for the corresponding HTTP status.
export function taskRefusal(status: number, body: unknown) {
  if (status === 429 && Schema.is(allowanceReset)(body)) {
    return {
      message: allowanceMessage(body.resetsAt),
      resetsAt: body.resetsAt,
      account: body.account,
    };
  }
  if (Schema.is(failureMessage)(body)) {
    const match = Object.values(taskFailures).find(
      ([code, message]) => code === status && message === body.message,
    );
    if (match) return { message: match[1] };
  }
}

// A trusted launcher supplies both values. Never infer the console origin
// from a run, a task module, or the backend's submission configuration.
export const ownerConnection = Schema.Struct({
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
});

const hold = Schema.NullOr(
  Schema.Literals(["compatibility", "allowance", "dependency"]),
);
const commit = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/));
const outcome = [
  "queued",
  "starting",
  "running",
  "finishing",
  "recovery",
  "succeeded",
  "failed",
  "interrupted",
  "expired",
] as const;

// Keep the command response separate from logs, customer data and the
// compatibility review action. A status read cannot approve a version.
export const runStatus = Schema.Struct({
  ...receipt.fields,
  taskId,
  releaseId: receipt.fields.id,
  commit,
  status: Schema.Literals([...outcome, "waiting", "cancelling", "cancelled"]),
  retryHold: hold,
  heldByVersion: Schema.NullOr(positive),
  externalChange: Schema.Boolean,
  apiChange: Schema.NullOr(
    Schema.Struct({
      serviceId: receipt.fields.id,
      releaseId: receipt.fields.id,
      commit,
      rollback: Schema.Boolean,
    }),
  ),
  deadline: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  ),
  canCancel: Schema.Boolean,
  expiresAt: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/)),
  ),
  hookState: Schema.NullOr(Schema.Literals(outcome)),
  hookHold: hold,
});

export const allowanceReset = Schema.Struct({
  resetsAt: Schema.String.check(
    Schema.isPattern(/^\d{4}-(0[1-9]|1[0-2])-01T00:00:00\.000Z$/),
  ),
  account: Schema.Literal("/account"),
});

export function allowanceMessage(resetsAt: string) {
  const date = resetsAt.slice(0, 10);
  return `Usage quota exhausted. Resets on ${date} at 00:00 UTC. See Account for upgrade options.`;
}

export const resources = Schema.Struct({
  profileId: Schema.optionalKey(taskId),
  scratchBytes: Schema.optionalKey(positive),
  timeoutSeconds: Schema.optionalKey(positive),
});

// The guest knows the largest supported policy. The publisher applies
// the owner's (possibly smaller) plan limit.
export const retryPolicy = Schema.Struct({
  safe: Schema.Literal(true),
  maxAdditionalAttempts: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 10 }),
  ),
});

export const hook = Schema.Struct({
  retry: Schema.optionalKey(
    Schema.Struct({
      safe: Schema.Literal(true),
      maxAdditionalAttempts: Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: 2 }),
      ),
    }),
  ),
});

const modulePath = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter(taskModule),
);

export const definition = Schema.Struct({
  module: modulePath,
  exportName: Schema.String.check(
    Schema.isPattern(/^[a-zA-Z_$][a-zA-Z0-9_$]{0,127}$/),
  ),
  id: taskId,
  resources: Schema.optionalKey(resources),
  retry: Schema.optionalKey(retryPolicy),
  onFailure: Schema.optionalKey(hook),
  onCancel: Schema.optionalKey(hook),
  serialization: Schema.Literal("json"),
});

export const issue = Schema.Literals([
  "id",
  "exportName",
  "handler",
  "resources",
  "retry",
  "hook",
  "serialization",
  "options",
  "import",
]);
export const report = Schema.Union([
  Schema.Struct({ tasks: Schema.Array(definition) }),
  Schema.Struct({ error: issue, module: modulePath }),
]);

const excluded = new Set([
  "node_modules",
  "vendor",
  "dist",
  "build",
  "out",
  "coverage",
  "generated",
  "__generated__",
  "target",
]);

// Use the original service-relative archive names. Install and build scripts
// cannot add discovery roots by writing generated JS alongside the sources.
export function taskModule(name: string) {
  const parts = name.split("/");
  return (
    parts[0] === "tasks" &&
    !parts.some(
      (part) =>
        !part || part.startsWith(".") || excluded.has(part.toLowerCase()),
    ) &&
    !/[\\:\p{Cc}]/u.test(name) &&
    !/\.(d|generated|gen|min)\.[cm]?[jt]s$/.test(name) &&
    /\.[cm]?[jt]s$/.test(name)
  );
}
