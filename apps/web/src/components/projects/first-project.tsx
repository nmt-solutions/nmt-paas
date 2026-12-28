import Link from "next/link";
import { ChevronRight, FolderPlus } from "lucide-react";
import { LinkFeedback } from "@/components/link-feedback";
import { Empty, EmptyContent, EmptyHeader } from "@/components/ui/empty";
import { serviceOptions } from "./service-options";

export function FirstProject() {
  return (
    <Empty className="glass-panel mx-auto max-w-3xl flex-none items-start gap-6 rounded-3xl border-solid p-5 text-left sm:p-8">
      <EmptyHeader className="max-w-xl items-start">
        <h2 className="text-2xl font-semibold">No projects yet</h2>
        <p className="text-sm leading-6 text-muted-foreground">
          Choose a service to get started. For an app, you’ll pick a GitHub
          repository next.
        </p>
      </EmptyHeader>
      <EmptyContent className="grid max-w-none gap-3 sm:grid-cols-2">
        {serviceOptions.map(({ kind, label, icon: Icon, description }) => (
          <Link
            key={kind}
            href={"/projects/new?service=" + kind}
            className="glass-row group flex items-center gap-3 p-4 hover:border-primary/60"
          >
            <Icon className="size-5 shrink-0 text-primary" />
            <span className="flex flex-1 flex-col gap-1">
              <span className="font-heading text-base font-semibold">
                {label}
              </span>
              <span className="text-sm text-muted-foreground">
                {description}
              </span>
            </span>
            <LinkFeedback label={`Opening ${label} setup`}>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
            </LinkFeedback>
          </Link>
        ))}
      </EmptyContent>
      <Link
        href="/projects/new"
        className="inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
      >
        <LinkFeedback label="Opening new project">
          <FolderPlus className="size-4" />
        </LinkFeedback>
        Start with an empty project
      </Link>
    </Empty>
  );
}
