/** Display the historical execution result without implying current health. */
export function deploymentStatusLabel(status: string) {
  if (status === "success") return "Container started";
  // Admission uses the existing queued status before handoff is confirmed.
  if (status === "queued") return "Pending";
  return status;
}

export function deploymentSummary(
  deployment:
    | {
        status: string;
        dispatch: { state: string } | null;
      }
    | undefined,
) {
  if (!deployment) return "Not deployed";
  // A declined request keeps the initial execution status in the database.
  if (deployment.status === "queued") {
    if (deployment.dispatch?.state === "rejected") return "Rejected";
    if (deployment.dispatch?.state === "dispatched") return "Queued";
  }
  return deploymentStatusLabel(deployment.status);
}

export function operationStatus(
  deployment: { status: string; executionComplete: boolean },
  dispatch: "pending" | "dispatched" | "rejected",
  superseded: boolean,
) {
  const details: string[] = [];
  if (superseded) {
    details.push("A newer deployment was requested.");
  } else if (dispatch === "rejected") {
    details.push("Deployment rejected. Contact support before retrying.");
  } else if (dispatch === "pending") {
    details.push("Waiting for confirmation. We’ll retry automatically.");
  } else if (deployment.status === "queued") {
    details.push("Queued. Waiting to start.");
  }

  if (deployment.status === "success") {
    details.push("Container started.");
    if (!deployment.executionComplete && !superseded) {
      details.push("Recovery pending.");
    }
    details.push("Application readiness has not been checked.");
  } else if (deployment.status === "failed") {
    details.push("Deployment failed. Check the logs.");
  } else if (!superseded && deployment.status !== "queued") {
    details.push(`Last reported step · ${deployment.status}`);
  }
  return details.join(" ");
}
