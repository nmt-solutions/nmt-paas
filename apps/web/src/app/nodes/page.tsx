"use client";

import { useWorkloadNodes, WorkloadNodes } from "../admin/workload-nodes";

export default function NodesPage() {
  const nodes = useWorkloadNodes();
  return (
    <div className="mx-auto w-full max-w-5xl">
      {nodes.isPending ? (
        <p role="status">Loading nodes…</p>
      ) : nodes.error?.data?.code === "FORBIDDEN" ? (
        <p>Node access required.</p>
      ) : (
        <WorkloadNodes nodes={nodes} />
      )}
    </div>
  );
}
