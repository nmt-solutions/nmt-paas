import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import { ConsoleSubmission, submitTask } from "@/services/task-submission";
import { failure, readRequest, respond } from "../response";

export async function POST(request: Request) {
  const session = await consoleSession();
  if (!session || request.headers.has("authorization")) {
    return failure("session");
  }
  const program = Effect.gen(function* () {
    const body = yield* readRequest(request);
    const input = yield* Schema.decodeUnknownEffect(ConsoleSubmission)(body, {
      onExcessProperty: "error",
    });
    return yield* submitTask(session.user.id, input);
  });
  return respond(program);
}
