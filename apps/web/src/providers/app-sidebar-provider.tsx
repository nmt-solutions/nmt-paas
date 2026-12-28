"use client";

import { usePathname } from "next/navigation";
import { createContext, useEffect, type PropsWithChildren } from "react";
import { AppSidebar, type Profile } from "@/components/app-sidebar/app-sidebar";
import { SiteHeader } from "@/components/app-sidebar/site-header";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { getActiveRoute } from "@/routes";
import SignIn, { SwitchAccount } from "@/components/auth/signin";

export const ConsoleOwner = createContext<string | null>(null);

export default function AppSidebarProvider({
  children,
  profile,
}: PropsWithChildren<{ profile: Profile | null }>) {
  const activeRoute = getActiveRoute(usePathname());
  const ownerId = profile?.id ?? null;

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;

    // The server decides who is signed in. A change in another tab only
    // triggers a fresh load, discarding open dialogs and cached owner data.
    const channel = new BroadcastChannel("nmt-console-owner");
    channel.onmessage = ({ data }) => {
      if (
        ownerId &&
        data !== ownerId &&
        getActiveRoute(window.location.pathname)?.sidebar
      ) {
        window.location.reload();
      }
    };
    channel.postMessage(ownerId);
    return () => channel.close();
  }, [ownerId]);

  if (!profile && activeRoute?.isProtected) {
    return (
      <main className="mx-auto grid min-h-screen w-full max-w-md content-center p-5">
        <div className="glass-panel space-y-5 p-6">
          <h1 className="text-xl font-semibold">
            Your session ended. Log in again.
          </h1>
          <div className="flex flex-wrap items-center gap-3">
            <SignIn />
            <SwitchAccount />
          </div>
        </div>
      </main>
    );
  }

  if (!activeRoute?.sidebar || !profile) {
    return <>{children}</>;
  }

  return (
    <SidebarProvider>
      <AppSidebar profile={profile} />
      <SidebarInset className="min-w-0 bg-transparent p-3 sm:p-4">
        <SiteHeader />
        <div className="@container/main mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 pt-5 pb-8 sm:p-4 sm:pt-8 lg:px-7">
          {activeRoute.path === "/account" && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm wrap-anywhere text-muted-foreground">
                Signed in as {profile.email}
              </p>
              <SwitchAccount />
            </div>
          )}
          <ConsoleOwner value={ownerId}>{children}</ConsoleOwner>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
