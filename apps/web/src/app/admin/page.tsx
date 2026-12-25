import { DisposableTargets } from "./disposable-targets";
import { TestRuntimes } from "./test-runtimes";
import { WorkloadNodes } from "./workload-nodes";
import { Provisioning } from "./provisioning";
import { ImageCleanup } from "./image-cleanup";
import { Suspense } from "react";
import { AuditHistory } from "./audit-history";
import { OperationalHealth } from "./operational-health";

export default function AdminPage() {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <OperationalHealth />
      <Suspense>
        <AuditHistory />
      </Suspense>
      <ImageCleanup />
      <WorkloadNodes />
      <Provisioning />
      <TestRuntimes />
      <DisposableTargets />
    </div>
  );
}
