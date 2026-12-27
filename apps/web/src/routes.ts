import {
  CircleUserRound,
  FileBox,
  Grid2x2,
  Home,
  LayoutDashboard,
  Server,
  type Loader2,
} from "lucide-react";
import { match } from "path-to-regexp";

export type Route = {
  label: string;
  path: string;
  icon: typeof Loader2;
  isProtected: boolean;
  sidebar: boolean;
  isSidebarItem: boolean;
  sidebarPermission?: string;
};

export const appRoutes: Route[] = [
  {
    label: "Home",
    path: "/",
    icon: Home,
    isProtected: false,
    sidebar: false,
    isSidebarItem: true,
  },
  {
    label: "Dashboard",
    path: "/dashboard",
    icon: LayoutDashboard,
    isProtected: true,
    sidebar: true,
    isSidebarItem: true,
  },
  {
    label: "Projects",
    path: "/projects",
    icon: Grid2x2,
    isProtected: true,
    sidebar: true,
    isSidebarItem: true,
  },
  {
    label: "Account",
    path: "/account",
    icon: CircleUserRound,
    isProtected: true,
    sidebar: true,
    isSidebarItem: true,
  },
  {
    label: "Nodes",
    path: "/nodes",
    icon: Server,
    isProtected: true,
    sidebar: true,
    isSidebarItem: true,
    sidebarPermission: "nodes:manage",
  },
  {
    label: "Admin",
    path: "/admin",
    icon: Server,
    isProtected: true,
    sidebar: true,
    isSidebarItem: true,
    sidebarPermission: "admin",
  },
  {
    label: "Connect GitHub",
    path: "/connect/github",
    icon: FileBox,
    isProtected: true,
    sidebar: false,
    isSidebarItem: false,
  },
  {
    label: "New project",
    path: "/projects/new",
    icon: FileBox,
    isProtected: true,
    sidebar: true,
    isSidebarItem: false,
  },
  {
    label: "Import project",
    path: "/projects/new/import/:repoId",
    icon: FileBox,
    isProtected: true,
    sidebar: true,
    isSidebarItem: false,
  },
  {
    label: "Task run",
    path: "/projects/runs/:runId",
    icon: FileBox,
    isProtected: true,
    sidebar: true,
    isSidebarItem: false,
  },
  {
    label: "Application",
    path: "/projects/:projectId/apps/:appId",
    icon: FileBox,
    isProtected: true,
    sidebar: true,
    isSidebarItem: false,
  },
];

export const getActiveRoute = (pathname: string) => {
  return appRoutes.find((route) => match(route.path)(pathname));
};
