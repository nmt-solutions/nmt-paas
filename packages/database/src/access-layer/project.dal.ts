import { eq, InferInsertModel } from "drizzle-orm";
import { database } from "..";
import { Projects } from "../schema";
import { UpdateInput } from "../utils/types";
import {
  activeAppEligibility,
  activeDeploymentEligibility,
  activeDomains,
} from "./app-eligibility";

export const getProject = async (projectId: number) => {
  return database.query.Projects.findFirst({
    where: { id: projectId, resourceStatus: "active" },
  });
};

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
    services: services.flatMap(({ retirement, ...service }) =>
      retirement ? [] : [service],
    ),
    retiredServices: services.flatMap(({ retirement, id, name, kind }) =>
      retirement?.environmentId === project.productionEnvironmentId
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
  }));
};

export const createProject = async (
  params: InferInsertModel<typeof Projects>,
) => {
  const [project] = await database.insert(Projects).values(params).returning();

  return project;
};

export const updateProject = (
  params: UpdateInput<InferInsertModel<typeof Projects>, "id">,
  updatedBy: string,
) => {
  return database
    .update(Projects)
    .set({ ...params, modifiedBy: updatedBy, id: undefined })
    .where(eq(Projects.id, params.id));
};
