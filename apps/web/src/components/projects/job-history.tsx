import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import type { ApiChange } from "@repo/database/schema";

export function apiChangeLabel(change: ApiChange) {
  const action = change.rollback ? "rolled back to" : "changed to";
  return `${change.name} ${action} ${change.commit.slice(0, 8)}`;
}

export function JobHistory({
  target,
}: {
  target: { projectId: number; serviceId: string };
}) {
  const [open, setOpen] = useState(false);
  const trpc = useTRPC();
  const history = useQuery(
    trpc.project.jobHistory.queryOptions(target, {
      enabled: open,
      retry: false,
      gcTime: 0,
      refetchInterval: open ? 5000 : false,
    }),
  );
  return (
    <details
      className="min-w-0 border-t pt-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">Release history</summary>
      {history.isError ? (
        <p role="alert">Release history unavailable.</p>
      ) : history.isPending ? (
        <p>Checking releases…</p>
      ) : !history.data.length ? (
        <p className="mt-2 text-muted-foreground">No completed builds yet.</p>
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
                  <span>
                    Release ID <code>{item.releaseId}</code>
                  </span>
                  {item.apiChange && (
                    <span>
                      {apiChangeLabel(item.apiChange)} · API release{" "}
                      <code>{item.apiChange.releaseId}</code>
                    </span>
                  )}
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
    </details>
  );
}
