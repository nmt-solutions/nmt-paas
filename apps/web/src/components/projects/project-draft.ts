import { useContext, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { z } from "zod";
import { ConsoleOwner } from "@/providers/app-sidebar-provider";
import { serviceOptions } from "./service-options";

// Keep only editable setup fields in this tab. The server resolves the
// repository and commit against the current owner's installation on save.
const draftSchema = z.object({
  owner: z.string(),
  projectId: z.number().optional(),
  name: z.string(),
  services: z.array(
    z.object({
      kind: z.enum(["frontend", "backend", "database", "job"]),
      name: z.string(),
      source: z
        .object({
          repoId: z.number(),
          branch: z.string().nullable(),
          rootDirectory: z.string(),
        })
        .optional(),
    }),
  ),
});

export type ProjectDraft = Omit<z.infer<typeof draftSchema>, "owner">;
export type ServiceDraft = ProjectDraft["services"][number];
export const draftKey = "github.projectDraft";

export function useProjectDraft(projectId?: number) {
  const owner = useContext(ConsoleOwner);
  const params = useSearchParams();
  const resume = projectId
    ? params.get("add") === String(projectId)
    : params.get("resume") === "github";
  const [draft, setDraft] = useState<ProjectDraft>(() => {
    if (resume && owner && typeof window !== "undefined") {
      try {
        const saved = draftSchema.parse(
          JSON.parse(sessionStorage.getItem(draftKey) ?? "null"),
        );
        if (saved.owner === owner && saved.projectId === projectId) {
          return { projectId, name: saved.name, services: saved.services };
        }
      } catch {
        // Missing or stale drafts never prevent manual setup.
      }
    }
    const service =
      !projectId &&
      serviceOptions.find((item) => item.kind === params.get("service"));
    const services = service
      ? [{ kind: service.kind, name: service.label }]
      : [];
    return { projectId, name: "", services };
  });

  useEffect(() => {
    if (!resume) return;
    try {
      sessionStorage.removeItem(draftKey);
    } catch {
      // A connection can complete even if tab storage is disabled.
    }
    if (!projectId) window.history.replaceState(null, "", "/projects/new");
  }, [resume, projectId]);

  return [draft, setDraft] as const;
}
