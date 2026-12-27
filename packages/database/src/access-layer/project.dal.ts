import { database } from "..";
import type { ProjectServices } from "../schema";
import {
  activeAppEligibility,
  activeDeploymentEligibility,
  activeDomains,
} from "./app-eligibility";

export const getUserProjects = async (userId: string) => {
  const projects = await database.query.Projects.findMany({
    where: { userId, resourceStatus: "active" },
    with: {
      services: {
        columns: {
          id: true,
          name: true,
          kind: true,
          source: true,
          retirement: true,
        },
        where: { createdBy: userId },
        orderBy: { createdAt: "asc", kind: "asc", id: "asc" },
      },
      apps: {
        where: activeAppEligibility(userId),
        with: {
          appDomains: activeDomains(userId),
          deployments: {
            where: activeDeploymentEligibility(userId),
            with: {
              dispatch: {
                where: { userId },
                columns: { state: true },
              },
            },
          },
        },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return projects.map(({ services, ...project }) => ({
    ...project,
    ...serviceLists(services, project.productionEnvironmentId),
  }));
};

type ServiceSummary = Pick<
  typeof ProjectServices.$inferSelect,
  "id" | "name" | "kind" | "retirement"
>;

// Never send the underlying cleanup tasks or credential IDs to the console.
export function serviceLists<T extends ServiceSummary>(
  services: T[],
  environmentId: string,
) {
  return {
    services: services.flatMap(({ retirement, ...service }) =>
      retirement ? [] : [service],
    ),
    retiredServices: services.flatMap(({ retirement, id, name, kind }) =>
      retirement?.environmentId === environmentId
        ? [
            {
              id,
              name,
              kind,
              pending: retirement.pending.length,
              credentialsPending: retirement.pending.some(
                (item) => "secrets" in item,
              ),
            },
          ]
        : [],
    ),
  };
}
