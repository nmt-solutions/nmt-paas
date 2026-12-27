"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTRPC } from "@/trpc/client";

const delivery = {
  pending: "Email pending",
  sending: "Email pending",
  accepted: "Email pending confirmation",
  delivered: "Email delivered",
  bounced: "Email bounced",
  failed: "Email failed",
  unknown: "Delivery unconfirmed",
  review: "Delivery needs review",
};

const created = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function Notifications() {
  const trpc = useTRPC();
  const [before, setBefore] = useState<string>();
  const notices = useQuery(
    trpc.account.notices.queryOptions(before ? { before } : {}, {
      refetchInterval: 10000,
      retry: false,
      gcTime: 0,
    }),
  );
  if (notices.isError)
    return (
      <div role="alert" className="glass-panel p-5 text-sm">
        Notifications unavailable.{" "}
        <Button variant="outline" size="sm" onClick={() => notices.refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!notices.data || (!before && !notices.data.items.length)) return null;
  const { items, older, emailEnabled } = notices.data;
  return (
    <section
      id="notifications"
      className="glass-panel min-w-0 scroll-mt-28 p-5 sm:p-6"
    >
      <h3 className="text-lg font-semibold">Notifications</h3>
      <ul aria-label="Notifications" className="divide-y text-sm">
        {items.map((item) => (
          <li className="space-y-1 py-3 wrap-anywhere" key={item.id}>
            <p className="font-medium">
              {item.service}{" "}
              {
                {
                  published: "published version " + item.version,
                  cutover: "entered production",
                  rollback: "rolled back",
                  timedOut: "readiness timed out",
                  failed: "could not roll back",
                  exhausted: "Compute allowance used up",
                }[item.event]
              }
            </p>
            <p className="text-muted-foreground">
              {item.project ?? "Account"} ·{" "}
              <time dateTime={new Date(item.createdAt).toISOString()}>
                {created.format(new Date(item.createdAt))}
              </time>{" "}
              ·{" "}
              <span
                className={
                  ["bounced", "failed", "review"].includes(item.status)
                    ? "font-medium text-warning"
                    : undefined
                }
              >
                {item.status === "pending" && !emailEnabled
                  ? "Email off"
                  : delivery[item.status]}
              </span>
            </p>
            {item.held.map((job) => (
              <p key={job.releaseId}>
                Version {job.version} ·{" "}
                <Link
                  className="font-medium text-primary hover:underline"
                  href={"/projects?release=" + job.serviceId}
                >
                  Review {job.name}
                </Link>
              </p>
            ))}
            {item.event === "exhausted" && (
              <a
                className="font-medium text-primary hover:underline"
                href="#plan"
              >
                View allowance
              </a>
            )}
            {item.serviceId && !item.held.length && (
              <Link
                className="font-medium text-primary hover:underline"
                href={"/projects?release=" + item.serviceId}
              >
                {item.event === "timedOut" || item.event === "failed"
                  ? "Check service"
                  : "View release"}
              </Link>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {before && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setBefore(undefined)}
          >
            Latest notifications
          </Button>
        )}
        {older && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setBefore(items.at(-1)?.id)}
          >
            Older notifications
          </Button>
        )}
      </div>
    </section>
  );
}
