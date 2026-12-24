import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";
import type { AppRouter } from "@/trpc/routers/_app";
import type { ApiChange } from "@repo/database/schema";

type HistoryItem =
  inferRouterOutputs<AppRouter>["project"]["jobHistory"][number];

export function apiChangeLabel(change: ApiChange) {
  const action = change.rollback ? "rolled back to" : "changed to";
  return `${change.name} ${action} ${change.commit.slice(0, 8)}`;
}

export function CompatibilityActions({
  item,
  pending,
  submit,
  reviewOnly = false,
}: {
  item: Pick<HistoryItem, "label" | "held" | "compatibility" | "apiChange">;
  pending: boolean;
  submit: (action: "flag" | "resume") => void;
  reviewOnly?: boolean;
}) {
  const [reviewed, setReviewed] = useState("");
  const review = item.compatibility;
  if (!review) return null;

  const api = review.linked;
  const currentChange =
    item.apiChange && item.apiChange.releaseId === api?.target.releaseId;
  const version = item.label.toLowerCase();
  const confirmed = reviewed === review.target.review;
  return (
    <div className="grid min-w-0 gap-2 pb-2">
      {!item.held && review.reviewedAt && (
        <span>
          Reviewed for production ·{" "}
          {new Date(review.reviewedAt).toLocaleString()}
        </span>
      )}
      {review.externalChange && (
        <span>
          External API changed · Flagged{" "}
          {new Date(review.externalChange).toLocaleString()}
        </span>
      )}
      {review.heldByVersion && (
        <span>Version {review.heldByVersion} was published</span>
      )}
      {item.apiChange && (
        <span>
          {apiChangeLabel(item.apiChange)} ·{" "}
          {currentChange ? "Production API release" : "API release"}{" "}
          <code>{item.apiChange.releaseId}</code>
        </span>
      )}
      {item.held && (
        <>
          {!currentChange && (
            <span>
              {api ? (
                <>
                  Production API · {api.name} ·{" "}
                  <code>
                    {api.target.releaseId ?? "Awaiting first release"}
                  </code>
                </>
              ) : (
                "No linked production API"
              )}
            </span>
          )}
          <span>Only eligible work resumes. Deadlines stay the same.</span>
          <label className="flex items-center gap-2 text-foreground">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={confirmed}
              disabled={pending}
              onChange={(event) =>
                setReviewed(event.target.checked ? review.target.review : "")
              }
            />
            I reviewed {version} for production
          </label>
          <Button
            size="sm"
            className="justify-self-start"
            disabled={pending || !confirmed}
            onClick={() => submit("resume")}
          >
            Resume {version}
          </Button>
        </>
      )}
      {!reviewOnly && (
        <>
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            disabled={pending}
            onClick={() => submit("flag")}
          >
            Flag external API change
          </Button>
          <span>
            {item.held
              ? "Requires a fresh review."
              : "Pauses future attempts for this version."}
          </span>
        </>
      )}
    </div>
  );
}

export function JobHistory({
  target,
  refresh,
}: {
  target: { projectId: number; serviceId: string };
  refresh: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState<string>();
  const trpc = useTRPC();
  const history = useQuery(
    trpc.project.jobHistory.queryOptions(
      before ? { ...target, before } : target,
      {
        enabled: open,
        retry: false,
        gcTime: 0,
        refetchInterval: open ? 5000 : false,
      },
    ),
  );
  const older = history.data?.length === 20 ? history.data.at(-1) : null;
  const change = useMutation(
    trpc.project.changeJobCompatibility.mutationOptions({
      onSettled: async () => {
        await Promise.all([history.refetch(), refresh()]);
      },
    }),
  );
  return (
    <details
      className="min-w-0 border-t pt-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Release history</summary>
      {before && (
        <Button
          size="sm"
          variant="ghost"
          disabled={change.isPending}
          onClick={() => setBefore(undefined)}
        >
          Latest releases
        </Button>
      )}
      {history.isError ? (
        <p role="alert">Release history unavailable.</p>
      ) : history.isPending ? (
        <p>Checking releases…</p>
      ) : !history.data.length ? (
        <p className="mt-2 text-muted-foreground">
          {before ? "No older releases." : "No completed builds yet."}
        </p>
      ) : (
        <ol
          aria-label="Job releases"
          className="mt-2 grid gap-2 text-xs wrap-anywhere"
        >
          {history.data.map((item) => (
            <li key={item.releaseId}>
              <details>
                <summary className="cursor-pointer py-1">
                  {item.label} · <code>{item.commit.slice(0, 8)}</code>
                  {item.held && " · On hold"}
                  <span className="ml-2 text-muted-foreground">
                    {item.automatic ? "Push" : "Apply"} ·{" "}
                    {item.createdAt.toLocaleString()}
                  </span>
                </summary>
                <div className="grid gap-1 py-2 text-muted-foreground">
                  <CompatibilityActions
                    item={item}
                    pending={change.isPending}
                    submit={(action) => {
                      if (item.compatibility) {
                        change.mutate({ ...item.compatibility.target, action });
                      }
                    }}
                  />
                  {change.isError &&
                    change.variables.releaseId === item.releaseId && (
                      <p role="alert">{change.error.message}</p>
                    )}
                  <span>
                    Release ID <code>{item.releaseId}</code>
                  </span>
                  <span>
                    {item.repository} · {item.branch}
                    {item.root && ` · ${item.root}`}
                  </span>
                  <span>
                    Commit <code>{item.commit}</code>
                  </span>
                  <span>
                    Selection <code>{item.sourceDigest}</code>
                  </span>
                  {item.archive && (
                    <span>
                      Source archive <code>{item.archive}</code>
                    </span>
                  )}
                  {item.image && (
                    <span>
                      Image <code>{item.image}</code>
                    </span>
                  )}
                  {item.tasks?.map((task) => (
                    <span key={task.id}>
                      {task.id} ·{" "}
                      <code>
                        {task.module}#{task.exportName}
                      </code>
                    </span>
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
      {!history.isError && older && (
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          disabled={change.isPending}
          onClick={() => setBefore(older.releaseId)}
        >
          Older releases
        </Button>
      )}
    </details>
  );
}
