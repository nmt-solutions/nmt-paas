export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    // Fail before creating timers or consuming any restored queue.
    const { database } = await import("@repo/database");
    const { sql } = await import("@repo/database/drizzle-orm");
    await database.execute(sql`select 1`);
    const { startDeploymentDispatchRecovery } =
      await import("./services/deployment-dispatch");
    startDeploymentDispatchRecovery();
    const { startAuditCleanup } = await import("./services/security-audit");
    startAuditCleanup();
    const { default: activation } = await import("./config/activation.json");
    const { startCapacityRecovery } =
      await import("./services/capacity-recovery");
    startCapacityRecovery(activation);

    // Keep inactive providers out of the recovery startup path. Each
    // worker still validates its full policy before doing any work.
    const { default: billing } = await import("./config/billing.json");
    if (billing.checkout) {
      const { startPaymentRecovery } = await import("./services/payments");
      await startPaymentRecovery();
    }

    const { default: email } = await import("./config/email.json");
    if (email.enabled) {
      const { startNoticeDelivery } =
        await import("./services/notice-delivery");
      startNoticeDelivery();
    }

    if (activation.publicWorkloads) {
      const { startTaskWorker } = await import("./services/task-dispatch");
      startTaskWorker();
    }
  }
}
