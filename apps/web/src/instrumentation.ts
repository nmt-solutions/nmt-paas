type Recovery = Awaited<ReturnType<typeof import("./services/recovery").start>>;
const runtime = globalThis as typeof globalThis & {
  consoleRecovery?: Promise<Recovery>;
};

export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    // Next can re-register during development. Share startup and teardown
    // across those module instances, including concurrent registrations.
    runtime.consoleRecovery ??= import("./services/recovery")
      .then(async ({ start }) => {
        const recovery = await start();
        recovery.root.addObserver(() => {
          delete runtime.consoleRecovery;
        });
        return recovery;
      })
      .catch((error) => {
        delete runtime.consoleRecovery;
        throw error;
      });
    await runtime.consoleRecovery;
  }
}

export async function stopRecovery() {
  const recovery = await runtime.consoleRecovery;
  await recovery?.stop();
}
