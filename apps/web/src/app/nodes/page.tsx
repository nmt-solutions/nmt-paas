"use client";

import { ConsoleLoading } from "@/components/console-loading";

import { useWorkloadNodes, WorkloadNodes } from "../admin/workload-nodes";

export default function NodesPage() {
  const nodes = useWorkloadNodes();
  return (
    <div className="mx-auto w-full max-w-5xl">
      {nodes.isPending ? (
        <ConsoleLoading label="Loading nodes" />
      ) : nodes.error?.data?.code === "FORBIDDEN" ? (
        <p>Node access required.</p>
      ) : (
        <WorkloadNodes nodes={nodes} />
      )}
    </div>
  );
}
