import { managementLimit } from "@/services/management-limit";
import * as Effect from "effect/Effect";
import { consoleSession } from "@/services/console-session";
import { saveSchedule, removeSchedule } from "@/services/task-schedules";
import { failure, readRequest, respond } from "../response";

async function change(request: Request) {
  const session = await consoleSession();
  if (!session || request.headers.has("authorization"))
    return failure("session");
  const refusal = await Effect.runPromise(managementLimit(session.user.id));
  if (refusal) return refusal;
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json")
    return failure("scheduleInput");

  const remove = request.method === "DELETE";
  const program = Effect.gen(function* () {
    const body = yield* readRequest(request, remove ? 1024 : undefined);
    if (remove) {
      return yield* removeSchedule(session.user.id, body);
    }
    return yield* saveSchedule(session.user.id, body);
  });
  return respond(program, remove ? 200 : 201, "scheduleInput");
}

export { change as POST, change as DELETE };
