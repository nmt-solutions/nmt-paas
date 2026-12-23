import { DisposableTargets } from "./disposable-targets";
import { TestRuntimes } from "./test-runtimes";
import { WorkloadNodes } from "./workload-nodes";
import { ExecutionRecovery } from "./execution-recovery";

export default function AdminPage() {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <ExecutionRecovery />
      <WorkloadNodes />
      <TestRuntimes />
      <DisposableTargets />
    </div>
  );
}
