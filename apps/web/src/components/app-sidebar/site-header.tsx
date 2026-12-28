"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Plus } from "lucide-react";
import { LinkFeedback } from "@/components/link-feedback";
import { ToggleTheme } from "@/components/theme/toggle-theme";
import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { getActiveRoute } from "@/routes";

export function SiteHeader() {
  const pathname = usePathname();
  const route = getActiveRoute(pathname);
  const creatingProject = pathname.startsWith("/projects/new");

  return (
    <header className="glass-chrome sticky top-3 z-10 flex min-h-16 items-center gap-2 px-3 py-2 sm:top-4 sm:min-h-18 sm:gap-4 sm:px-5">
      <SidebarTrigger className="shrink-0 text-muted-foreground" />
      <h1 className="min-w-0 truncate border-l pl-3 text-base font-semibold sm:pl-5 sm:text-xl">
        {route?.label}
      </h1>
      <div className="ml-auto flex items-center gap-2 sm:gap-3">
        <ToggleTheme />
        {!creatingProject && (
          <Button asChild className="max-sm:h-10 max-sm:px-3 max-sm:text-xs">
            <Link href="/projects/new">
              <LinkFeedback label="Opening new project">
                <Plus />
              </LinkFeedback>
              New project
            </Link>
          </Button>
        )}
      </div>
    </header>
  );
}
