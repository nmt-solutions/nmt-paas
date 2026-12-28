import { AppWindow, Database, ListChecks, Server } from "lucide-react";

export const serviceOptions = [
  {
    kind: "frontend",
    label: "Frontend",
    icon: AppWindow,
    description: "Website or web app",
  },
  {
    kind: "backend",
    label: "Backend",
    icon: Server,
    description: "API or server",
  },
  {
    kind: "database",
    label: "Database",
    icon: Database,
    description: "PostgreSQL",
  },
  {
    kind: "job",
    label: "Job service",
    icon: ListChecks,
    description: "Background tasks",
  },
] as const;
