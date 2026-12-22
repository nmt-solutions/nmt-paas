"use client";

import { useAuth } from "@workos-inc/authkit-nextjs/components";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { appRoutes } from "@/routes";

const navItems = appRoutes.filter((route) => route.isSidebarItem);

export function NavMain() {
  const pathname = usePathname();
  const { permissions } = useAuth();
  const { setOpenMobile } = useSidebar();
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
                  onClick={() => setOpenMobile(false)}
                >
                  <item.icon />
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
