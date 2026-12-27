import * as Effect from "effect/Effect";

export const shutdown = Effect.callback<void>((resume) => {
  const stop = () => {
    remove();
    resume(Effect.void);
  };
  function remove() {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return Effect.sync(remove);
});
