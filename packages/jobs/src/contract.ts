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
