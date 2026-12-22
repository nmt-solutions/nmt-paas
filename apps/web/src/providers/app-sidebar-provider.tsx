"use client";

import { usePathname } from "next/navigation";
import type { PropsWithChildren } from "react";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SiteHeader } from "@/components/app-sidebar/site-header";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { getActiveRoute } from "@/routes";

export default function AppSidebarProvider({ children }: PropsWithChildren) {
  const activeRoute = getActiveRoute(usePathname());

  if (!activeRoute?.sidebar) {
    return <>{children}</>;
  }

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0 bg-transparent p-3 sm:p-4">
        <SiteHeader />
        <div className="@container/main mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 pt-5 pb-8 sm:p-4 sm:pt-8 lg:px-7">
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
