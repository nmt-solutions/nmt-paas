"use client";

import { Brand } from "@/components/brand";
import { NavMain } from "@/components/app-sidebar/nav-main";
import { NavUser } from "@/components/app-sidebar/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@/components/ui/sidebar";

export function AppSidebar() {
  return (
    <Sidebar collapsible="offcanvas" variant="floating" className="p-4 pr-0">
      <SidebarHeader className="px-5 py-5">
        <Brand href="/dashboard" />
      </SidebarHeader>
      <SidebarContent className="p-3">
        <NavMain />
      </SidebarContent>
      <SidebarFooter className="border-t p-3">
        <NavUser />
      </SidebarFooter>
    </Sidebar>
  );
}
