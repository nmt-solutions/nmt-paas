import { defineRelations } from "drizzle-orm";

import {
  Apps,
  DeploymentDispatches,
  DeploymentLogs,
  Deployments,
  EnvVars,
  AppDomains,
  Projects,
  ProjectServices,
  FrameworkConfig,
  GithubAppInstallations,
} from "./schema";

export const relations = defineRelations(
  {
    Apps,
    AppDomains,
    DeploymentDispatches,
    Deployments,
    DeploymentLogs,
    EnvVars,
    FrameworkConfig,
    GithubAppInstallations,
    Projects,
    ProjectServices,
  },
  (r) => ({
    Projects: {
      apps: r.many.Apps(),
      services: r.many.ProjectServices(),
      envVars: r.many.EnvVars(),
    },

    ProjectServices: {
      project: r.one.Projects({
        from: r.ProjectServices.projectId,
        to: r.Projects.id,
      }),
    },

    Apps: {
      project: r.one.Projects({
        from: r.Apps.projectId,
        to: r.Projects.id,
      }),

      appDomains: r.many.AppDomains(),

      deployments: r.many.Deployments(),

      frameworkConfig: r.one.FrameworkConfig(), // or one() if appId is unique
    },

    AppDomains: {
      app: r.one.Apps({
        from: r.AppDomains.appId,
        to: r.Apps.id,
      }),
    },

    Deployments: {
      dispatch: r.one.DeploymentDispatches({
        from: r.Deployments.id,
        to: r.DeploymentDispatches.deploymentId,
      }),
      app: r.one.Apps({
        from: r.Deployments.appId,
        to: r.Apps.id,
      }),

      deploymentLogs: r.many.DeploymentLogs(),
    },

    DeploymentLogs: {
      deployment: r.one.Deployments({
        from: r.DeploymentLogs.deploymentId,
        to: r.Deployments.id,
      }),
    },

    EnvVars: {
      project: r.one.Projects({
        from: r.EnvVars.projectId,
        to: r.Projects.id,
      }),
    },

    FrameworkConfig: {
      app: r.one.Apps({
        from: r.FrameworkConfig.appId,
        to: r.Apps.id,
      }),
    },
  }),
);
