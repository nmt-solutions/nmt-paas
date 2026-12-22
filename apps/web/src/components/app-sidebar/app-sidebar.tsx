"use client";

import { Brand } from "@/components/brand";
import type { UserInfo } from "@workos-inc/authkit-nextjs";
import { NavMain } from "@/components/app-sidebar/nav-main";
import { NavUser } from "@/components/app-sidebar/nav-user";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@/components/ui/sidebar";

export type Profile = Pick<
  UserInfo["user"],
  "id" | "email" | "firstName" | "lastName" | "profilePictureUrl"
> &
  Pick<UserInfo, "permissions">;

export function AppSidebar({ profile }: { profile: Profile }) {
  return (
    <Sidebar collapsible="offcanvas" variant="floating" className="p-4 pr-0">
      <SidebarHeader className="px-5 py-5">
        <Brand href="/dashboard" />
      </SidebarHeader>
      <SidebarContent className="p-3">
        <NavMain permissions={profile.permissions} />
      </SidebarContent>
      <SidebarFooter className="border-t p-3">
        <NavUser user={profile} />
      </SidebarFooter>
    </Sidebar>
  );
}
