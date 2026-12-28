import { appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { productionSettingsReport } from "../src/services/production-readiness.ts";

export function releaseDecision(report, event) {
  if (!["push", "workflow_dispatch"].includes(event)) return "blocked";
  if (report.configuration.length) return "blocked";
  if (report.target === "console") {
    const admission = report.publicWorkloads;
    if (typeof admission !== "boolean" || report.outgoingMail !== false)
      return "blocked";
    if (
      report.sourceReleases !== admission ||
      report.taskExecution !== admission
    )
      return "blocked";
    return "console";
  }
  if (event === "push" && report.publicWorkloads === false) return "paused";
  if (report.publicWorkloads !== true || report.workloads.length)
    return "blocked";
  return "ready";
}

export function reportRelease(report, event, summary, output) {
  const state = releaseDecision(report, event);
  const reasons = [...report.configuration, ...report.workloads];
  const title = {
    console: "Production console ready for approval",
    paused: "Automatic production deployment paused",
    blocked: "Production release blocked",
    ready: "Production settings ready for approval",
  }[state];
  let message = "No approval requested. No migrations or deployments ran.";
  if (state === "ready")
    message = "Only Wafa-Khan-05 can approve this revision.";
  if (state === "console") {
    message = report.publicWorkloads
      ? "Wafa-Khan-05 can approve database migrations and the Vercel console with releases and tasks enabled. Work waits for available capacity. The Linux host will stay unchanged."
      : "Wafa-Khan-05 can approve database migrations and the Vercel console only. The Linux host will stay unchanged.";
  }
  const lines = [
    "## " + title,
    "",
    message,
    "",
    ...(report.outgoingMail === false
      ? [
          "Outgoing mail is paused. Verify a live signed test receipt before enabling it.",
          "",
        ]
      : []),
    ...(state === "console"
      ? [
          report.publicWorkloads
            ? "### Separate worker and routing checks"
            : "### Customer workloads remain closed",
          "",
        ]
      : []),
    ...reasons.map((reason) => "- " + reason),
  ];
  appendFileSync(summary, lines.join("\n") + "\n");
  if (state === "paused") console.log("::warning::" + title + ". " + message);
  if (state === "blocked") console.error("::error::" + title + ". " + message);
  for (const reason of reasons) console.log("Blocked · " + reason);
  appendFileSync(output, "state=" + state + "\n");
  return state;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [event, summary, output] = process.argv.slice(2);
  const state = reportRelease(
    productionSettingsReport(),
    event,
    summary,
    output,
  );
  if (state === "blocked") process.exitCode = 1;
}
