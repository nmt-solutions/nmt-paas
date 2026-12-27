import * as Effect from "effect/Effect";
import { Buffer } from "node:buffer";
import process, { stdin } from "node:process";

// Bound the launcher's input separately from the compact JSON payload.
// A malformed byte must not turn into a different, accepted request.
async function readInput(maxBytes = 20_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Console input is too large.");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}

// Interruption must release a stalled private pipe before the CLI exits.
export function readConsoleInput(maxBytes) {
  return Effect.callback((resume) => {
    const pending = readInput(maxBytes).then(
      (value) => resume(Effect.succeed(value)),
      () => resume(Effect.fail(new Error("Invalid console input."))),
    );
    return Effect.promise(async () => {
      stdin.destroy();
      await pending;
    });
  });
}

export const interrupted = Effect.callback((resume) => {
  const stop = () => {
    remove();
    resume(Effect.succeed(1));
  };
  function remove() {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return Effect.sync(remove);
});
