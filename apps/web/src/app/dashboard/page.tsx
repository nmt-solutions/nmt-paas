"use client";

import { FirstProject } from "@/components/projects/first-project";
import Link from "next/link";
import { LinkFeedback } from "@/components/link-feedback";
import { DashboardLoading } from "@/components/console-loading";
import { Box, ChevronRight, Folder, GitCommitHorizontal } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { deploymentSummary } from "@/utils/deployment-status";

function statusColor(status?: string, dispatch?: string) {
  if (status === "success") return "bg-success";
  if (status === "failed" || dispatch === "rejected") return "bg-destructive";
  return "bg-muted-foreground";
}

export default function Dashboard() {
  const trpc = useTRPC();
  const projects = useQuery(trpc.project.list.queryOptions());

  if (projects.isPending) {
    return <DashboardLoading />;
  }

  if (projects.isError) {
    return (
      <div role="alert" className="space-y-3">
        <p>Couldn’t load your projects.</p>
        <Button variant="outline" onClick={() => projects.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const apps = projects.data.flatMap((project) =>
    project.apps.map((app) => ({
      ...app,
      projectName: project.name,
      latest: [...app.deployments].sort((a, b) => b.id - a.id)[0],
    })),
  );
  apps.sort((a, b) => (b.latest?.id ?? 0) - (a.latest?.id ?? 0));

  if (!projects.data.length) {
    return <FirstProject />;
  }

  const deployments = apps.flatMap((app) => app.deployments);
  const services = projects.data.reduce(
    (total, project) => total + project.services.length,
    apps.length,
  );
  const totals = [
    { label: "Projects", count: projects.data.length, icon: Folder },
    { label: "Services", count: services, icon: Box },
    {
      label: "Deployments",
      count: deployments.length,
      icon: GitCommitHorizontal,
    },
  ];
  const starts = deployments.filter(
    (deployment) => deployment.status === "success",
  ).length;
  const startRate = deployments.length
    ? Math.round((starts / deployments.length) * 100)
    : 0;

  return (
    <>
      <dl className="glass-panel grid grid-cols-3 divide-x py-5 sm:py-7">
        {totals.map(({ label, count, icon: Icon }) => (
          <div key={label} className="px-3 sm:px-7">
            <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground sm:text-sm">
              <Icon className="hidden size-4 text-primary sm:block" />
              {label}
            </dt>
            <dd className="mt-2 font-brand text-2xl font-medium tracking-tight tabular-nums sm:text-3xl">
              {count}
            </dd>
          </div>
        ))}
      </dl>
      <section className="glass-panel">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-5 sm:px-7">
          <h2 className="text-lg font-semibold sm:text-xl">
            {apps.length ? "Recent apps" : "Recent projects"}
          </h2>
          <Link
            className="inline-flex items-center gap-2 font-heading text-sm font-medium text-primary hover:underline"
            href="/projects"
          >
            All projects <LinkFeedback label="Opening projects" />
          </Link>
        </div>
        <ul className="divide-y">
          {!apps.length &&
            projects.data.slice(0, 5).map((project) => (
              <li key={project.id}>
                <Link
                  href={`/projects#project-${project.id}`}
                  className="group flex items-center gap-3 px-5 py-5 transition-colors hover:bg-accent/40 sm:px-7"
                >
                  <Folder className="size-5 shrink-0 text-primary" />
                  <span className="mr-auto min-w-0 font-brand font-medium">
                    {project.name}
                  </span>
                  <span className="shrink-0 text-sm text-muted-foreground">
                    {project.services.length === 1
                      ? "1 service"
                      : `${project.services.length} services`}
                  </span>
                  <LinkFeedback label={`Opening ${project.name}`}>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                  </LinkFeedback>
                </Link>
              </li>
            ))}
          {apps.slice(0, 5).map((app) => (
            <li key={app.id}>
              <Link
                href={`/projects/${app.projectId}/apps/${app.id}`}
                className="group flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-5 transition-colors hover:bg-accent/40 sm:px-7"
              >
                <span className="hidden size-10 shrink-0 place-items-center rounded-lg bg-muted text-primary sm:grid">
                  <Box className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-brand font-medium">{app.appName}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {app.projectName}
                  </p>
                </div>
                {app.latest && (
                  <span className="hidden items-center gap-1.5 font-mono text-xs text-muted-foreground lg:flex">
                    <GitCommitHorizontal className="size-4" />
                    {app.latest.commit.slice(0, 8)}
                  </span>
                )}
                <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground sm:text-sm">
                  <span
                    className={`size-2 shrink-0 rounded-full ${statusColor(app.latest?.status, app.latest?.dispatch?.state)}`}
                  />
                  {deploymentSummary(app.latest)}
                </span>
                <LinkFeedback label={`Opening ${app.appName}`}>
                  <ChevronRight className="size-4 text-muted-foreground group-hover:text-primary" />
                </LinkFeedback>
              </Link>
            </li>
          ))}
        </ul>
        {deployments.length > 0 && (
          <details className="border-t px-5 py-4 text-sm sm:px-7">
            <summary className="cursor-pointer font-heading font-medium text-muted-foreground">
              Deployment history
            </summary>
            <dl className="my-4 grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="font-medium">Container starts</dt>
                <dd className="mt-1 text-muted-foreground">
                  <strong className="mr-2 font-brand text-lg text-foreground">
                    {starts}
                  </strong>
                  <span>recorded across deployment history</span>
                </dd>
              </div>
              <div>
                <dt className="font-medium">Container start rate</dt>
                <dd className="mt-1 text-muted-foreground">
                  <strong className="mr-2 font-brand text-lg text-foreground">
                    {startRate}%
                  </strong>
                  <span>of recorded deployments</span>
                </dd>
              </div>
            </dl>
            <p className="text-muted-foreground">
              Application readiness has not been checked.
            </p>
          </details>
        )}
      </section>
    </>
  );
}
