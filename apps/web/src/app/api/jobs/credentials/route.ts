import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { consoleSession } from "@/services/console-session";
import { IssueTaskKey } from "@/services/job-settings";
import { issueTaskKey } from "@/services/task-credentials";
import { failure, readRequest, respond } from "../response";

export async function POST(request: Request) {
  const session = await consoleSession();
  if (!session || request.headers.has("authorization"))
    return failure("session");
  const refusal = await Effect.runPromise(managementLimit(session.user.id));
  if (refusal) return refusal;
  const program = Effect.gen(function* () {
    const body = yield* readRequest(request, 1024);
    const input = yield* Schema.decodeUnknownEffect(IssueTaskKey)(body, {
      onExcessProperty: "error",
    });
    return yield* issueTaskKey(session.user.id, input);
  });
  return respond(program, 201);
}
