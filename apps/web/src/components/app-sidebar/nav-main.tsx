"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { LinkFeedback } from "@/components/link-feedback";
import { usePathname } from "next/navigation";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { appRoutes } from "@/routes";

const navItems = appRoutes.filter((route) => route.isSidebarItem);

export function NavMain({ permissions }: { permissions?: string[] }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const lastPath = useRef(pathname);

  // Keep the tapped link and its progress indicator visible until navigation.
  useEffect(() => {
    if (lastPath.current !== pathname) {
      setOpenMobile(false);
      lastPath.current = pathname;
    }
  }, [pathname, setOpenMobile]);

  const visibleItems = navItems.filter(
    (item) =>
      !item.sidebarPermission || permissions?.includes(item.sidebarPermission),
  );

  return (
    <nav aria-label="Workspace">
      <SidebarMenu className="gap-1">
        {visibleItems.map((item) => {
          const active =
            item.path === pathname || pathname.startsWith(item.path + "/");
          return (
            <SidebarMenuItem key={item.path}>
              <SidebarMenuButton
                asChild
                className="h-11 gap-3 rounded-lg px-3 font-heading text-sm text-muted-foreground"
                isActive={active}
              >
                <Link
                  href={item.path}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    if (pathname === item.path) setOpenMobile(false);
                  }}
                >
                  <LinkFeedback label={`Opening ${item.label}`}>
                    <item.icon />
                  </LinkFeedback>
                  <span>{item.label}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </nav>
  );
}
