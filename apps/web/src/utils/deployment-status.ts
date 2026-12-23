/** Display the historical execution result without implying current health. */
export function deploymentStatusLabel(status: string) {
  if (status === "success") return "Container started";
  // Admission uses the existing queued status before handoff is confirmed.
  if (status === "queued") return "Pending";
  return status;
}

export function operationStatus(
  deployment: { status: string; executionComplete: boolean },
  dispatch: "pending" | "dispatched" | "rejected",
  superseded: boolean,
) {
  const details: string[] = [];
  if (superseded) {
    details.push("Superseded by a newer deployment.");
  } else if (dispatch === "rejected") {
    details.push(
      "Dispatch rejected by the host. Contact the operator before submitting again.",
    );
  } else if (dispatch === "pending") {
    details.push("Queue confirmation pending. Automatic recovery will retry.");
  } else if (deployment.status === "queued") {
    details.push("Queue confirmed. Waiting for execution.");
  }

  if (deployment.status === "success") {
    details.push("Container started.");
    if (!deployment.executionComplete && !superseded) {
      details.push("Recovery pending.");
    }
    details.push("Application readiness has not been checked.");
  } else if (deployment.status === "failed") {
    details.push("Execution failed. Check the deployment logs.");
  } else if (!superseded && deployment.status !== "queued") {
    details.push(`Last reported step · ${deployment.status}`);
  }
  return details.join(" ");
}
