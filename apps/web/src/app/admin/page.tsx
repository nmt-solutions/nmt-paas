"use client";

import { DisposableTargets } from "./disposable-targets";
import { TestRuntimes } from "./test-runtimes";
import { useWorkloadNodes, WorkloadNodes } from "./workload-nodes";
import { Provisioning } from "./provisioning";
import { ImageCleanup } from "./image-cleanup";
import { Suspense } from "react";
import { AuditHistory } from "./audit-history";
import { OperationalHealth } from "./operational-health";

export default function AdminPage() {
  const nodes = useWorkloadNodes();

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <OperationalHealth nodes={nodes} />
      <Suspense>
        <AuditHistory />
      </Suspense>
      <ImageCleanup />
      <WorkloadNodes nodes={nodes} />
      <Provisioning />
      <TestRuntimes />
      <DisposableTargets />
    </div>
  );
}
