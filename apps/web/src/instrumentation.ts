export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { startDeploymentDispatchRecovery } =
      await import("./services/deployment-dispatch");
    startDeploymentDispatchRecovery();
    const { default: activation } = await import("./config/activation.json");
    if (activation.publicWorkloads) {
      const { startCapacityRecovery } =
        await import("./services/capacity-recovery");
      startCapacityRecovery();
      const { startTaskWorker } = await import("./services/task-dispatch");
      startTaskWorker();
    }
  }
}
