import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import { cancelTask } from "@/services/task-cancellation";
import { ConsoleSubmission, submitTask } from "@/services/task-submission";
import { failure, readRequest, respond } from "../response";

export async function DELETE(request: Request) {
  const session = await consoleSession();
  if (!session || request.headers.has("authorization")) {
    return failure("session");
  }
  const refusal = await Effect.runPromise(managementLimit(session.user.id));
  if (refusal) return refusal;
  const program = Effect.gen(function* () {
    const body = yield* readRequest(request, 1024);
    return yield* cancelTask(session.user.id, body);
  });
  return respond(program, 200, "runInput");
}

export async function POST(request: Request) {
  const session = await consoleSession();
  if (!session || request.headers.has("authorization")) {
    return failure("session");
  }
  const refusal = await Effect.runPromise(managementLimit(session.user.id));
  if (refusal) return refusal;
  const program = Effect.gen(function* () {
    const body = yield* readRequest(request);
    const input = yield* Schema.decodeUnknownEffect(ConsoleSubmission)(body, {
      onExcessProperty: "error",
    });
    return yield* submitTask(session.user.id, input);
  });
  return respond(program);
}
