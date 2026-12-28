import { CirclePause } from "lucide-react";
import { missingReleaseChecks, releaseChecks } from "@/services/release-policy";

export function DeploymentPause({ saved = false }: { saved?: boolean }) {
  return (
    <div
      role="note"
      className="flex items-start gap-3 rounded-xl border border-warning/30 bg-warning/5 p-4 text-sm"
    >
      <CirclePause
        aria-hidden
        className="mt-0.5 size-5 shrink-0 text-warning"
      />
      <div className="min-w-0 space-y-1.5">
        <p className="font-heading text-base font-semibold">
          Deployments paused
        </p>
        <p className="max-w-prose leading-relaxed text-muted-foreground">
          {saved
            ? "Your repository and branch are saved. Builds are paused for all projects, including builds from GitHub pushes."
            : "You can connect GitHub and save settings. NMT has paused builds for all projects."}
        </p>
        {missingReleaseChecks.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium text-primary">
              Pending platform checks ({missingReleaseChecks.length})
            </summary>
            <p className="mt-2 text-muted-foreground">
              The NMT team needs to complete these checks before builds can
              start.
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
              {missingReleaseChecks.map((id) => (
                <li key={id}>{releaseChecks[id]}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}
