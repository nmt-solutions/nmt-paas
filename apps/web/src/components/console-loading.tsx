import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";

export function FormLoading({ label }: { label: string }) {
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        {label}
      </span>
      <Skeleton className="h-11 rounded-lg" />
      <Skeleton className="h-4 w-1/3 rounded" />
      <Skeleton className="h-11 rounded-lg" />
    </div>
  );
}

function ListPlaceholder() {
  return (
    <div className="glass-panel flex min-w-0 flex-col gap-5 p-5 sm:p-6">
      <div className="flex items-center justify-between">
        <Skeleton className="h-6 w-1/3 rounded" />
        <Skeleton className="h-9 w-24 rounded-lg" />
      </div>
      {[1, 2, 3].map((row) => (
        <div key={row} className="flex items-center gap-3 border-t pt-4">
          <Skeleton className="size-10 rounded-lg" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-1/2 rounded" />
            <Skeleton className="h-3 w-1/3 rounded" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ConsoleLoading({ label = "Loading…" }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="mx-auto w-full max-w-6xl">
      <ListPlaceholder />
    </div>
  );
}

export function ProjectsLoading() {
  return (
    <div
      role="status"
      aria-label="Loading projects"
      className="grid w-full gap-5 lg:grid-cols-2"
    >
      <ListPlaceholder />
      <ListPlaceholder />
    </div>
  );
}

export function DashboardLoading() {
  return (
    <div
      role="status"
      aria-label="Loading dashboard"
      className="flex flex-col gap-6"
    >
      <div className="glass-panel grid grid-cols-3 divide-x py-5 sm:py-7">
        {[1, 2, 3].map((item) => (
          <div key={item} className="flex min-w-0 flex-col gap-3 px-3 sm:px-7">
            <Skeleton className="h-4 w-20 max-w-full rounded" />
            <Skeleton className="h-8 w-10 rounded" />
          </div>
        ))}
      </div>
      <ListPlaceholder />
    </div>
  );
}

export function ProjectFormLoading() {
  return (
    <div
      role="status"
      aria-label="Opening new project"
      className="glass-panel mx-auto flex w-full max-w-3xl flex-col gap-5 p-5 sm:p-7"
    >
      <Skeleton className="h-5 w-32 rounded" />
      <Skeleton className="h-11 rounded-lg" />
      <Skeleton className="h-5 w-44 rounded" />
      <Skeleton className="h-4 w-2/3 rounded" />
      <div className="grid grid-cols-2 gap-2.5">
        {[1, 2, 3, 4].map((item) => (
          <Skeleton key={item} className="h-23 rounded-xl sm:h-19" />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
        <Skeleton className="h-4 w-2/5 rounded" />
        <Skeleton className="h-11 w-full rounded-lg sm:w-36" />
      </div>
    </div>
  );
}
