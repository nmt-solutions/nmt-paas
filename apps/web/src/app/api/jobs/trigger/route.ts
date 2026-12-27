import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { trigger } from "@nmt/jobs/contract";
import { triggerTask } from "@/services/task-submission";
import { failure, readRequest, respond } from "../response";

export async function POST(request: Request) {
  const authorization = request.headers.get("authorization");
  if (!authorization || request.headers.has("cookie")) return failure("key");
  const program = Effect.gen(function* () {
    const body = yield* readRequest(request);
    const input = yield* Schema.decodeUnknownEffect(trigger)(body, {
      onExcessProperty: "error",
    });
    return yield* triggerTask(authorization, input);
  });
  return respond(program);
}
